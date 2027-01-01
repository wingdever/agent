#!/usr/bin/env node
"use strict";

// Headless host: runs the same core as the desktop launcher without Electron.
// It owns one core instance, a loopback HTTP transport for local management,
// and the mutual-TLS remote listener used by paired mobile clients.
//
//   AGENT_REMOTE_PORT=18766 node host.js
//
// Environment:
//   AGENT_PORT           local HTTP port (default 18765, loopback only)
//   AGENT_API_TOKEN      optional bearer token for /api/call
//   AGENT_AUTH_TOKEN     self-hosted web login token; enables signed-cookie login
//   AGENT_PUBLIC_ORIGIN  public https origin behind the TLS reverse proxy
//   AGENT_REMOTE_PORT    remote mTLS port; setting it also enables the listener
//   AGENT_REMOTE_HOST    remote bind host (default 0.0.0.0)
//   AGENT_REMOTE_URL     public URL written into pairing payloads (e.g. https://host:18766)

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import readline from "node:readline";
import { createProxies } from "./proxies/registry.js";
import { createCore } from "./core/index.js";
import { createChannelConsumer } from "./core/channel-consumer/index.js";
import { startTransport, startRemoteTransport } from "./core/transport.js";
import { readSettings } from "./core/config/index.js";
import { PROJECT_ROOT } from "./lib/paths/index.js";

const DEFAULT_LOCAL_PORT = 18765;

function ensureUserConfig() {
  const userDir = path.join(PROJECT_ROOT, "user");
  fs.mkdirSync(userDir, { recursive: true });
  for (const name of ["providers.json", "kb-service.json"]) {
    const target = path.join(userDir, name);
    if (!fs.existsSync(target)) {
      fs.copyFileSync(path.join(PROJECT_ROOT, "assets", "user", name), target);
      console.log(`[host] seeded user/${name} from assets/user/${name}`);
    }
  }
}

// Approves remote pairing requests from the terminal when stdin is a TTY;
// otherwise logs each pending request once so it can be answered over the
// local loopback RPC (remote.pairing.answer). Returns a stop function.
export function watchPairingRequests(remote, { input = process.stdin, output = process.stdout } = {}) {
  const prompted = new Map(); // fingerprint -> pending request
  let asking = null;
  let rl = null;
  if (input.isTTY) {
    rl = readline.createInterface({ input, output });
  }
  const answer = (request, allow) => {
    try {
      remote.answer(request.fingerprint, allow);
      output.write(`[pairing] ${allow ? "allowed" : "denied"} "${request.name}" (${request.fingerprint})\n`);
    } catch (error) {
      output.write(`[pairing] ${error && error.message ? error.message : error}\n`);
    }
  };
  const timer = setInterval(() => {
    let pending = [];
    try { pending = remote.pendingRequests(); } catch (_) { return; }
    const active = new Set(pending.map((p) => p.fingerprint));
    for (const fp of [...prompted.keys()]) {
      if (!active.has(fp) && (!asking || asking.fingerprint !== fp)) prompted.delete(fp);
    }
    if (asking) return;
    for (const request of pending) {
      if (prompted.has(request.fingerprint)) continue;
      prompted.set(request.fingerprint, request);
      if (!rl) {
        output.write(`[pairing] pending request from "${request.name}" (${request.fingerprint}); approve via remote.pairing.answer on the local HTTP port\n`);
        continue;
      }
      asking = request;
      rl.question(`[pairing] Allow "${request.name}" (${request.fingerprint})? [y/N] `, (line) => {
        answer(request, /^y(es)?$/i.test(String(line || "").trim()));
        asking = null;
      });
      break;
    }
  }, 500);
  if (timer.unref) timer.unref();
  return () => {
    clearInterval(timer);
    if (rl) rl.close();
  };
}

export async function startHost(options = {}) {
  process.chdir(PROJECT_ROOT);
  ensureUserConfig();

  const proxies = await createProxies();
  const core = await createCore({ proxies, channels: null });
  // The headless host consumes the same channel-service instances as the
  // desktop app. Missing config or unreachable services are skipped silently.
  const channels = createChannelConsumer({ core, log: (line) => console.log(line) });
  await channels.start();

  const httpPort = options.httpPort === undefined
    ? Number(process.env.AGENT_PORT || DEFAULT_LOCAL_PORT)
    : Number(options.httpPort);
  const httpServer = await startTransport("http", core, {
    host: "127.0.0.1",
    port: httpPort,
    token: options.apiToken === undefined ? (process.env.AGENT_API_TOKEN || "") : String(options.apiToken || ""),
    authToken: options.authToken === undefined ? (process.env.AGENT_AUTH_TOKEN || "") : String(options.authToken || ""),
    publicOrigin: options.publicOrigin || process.env.AGENT_PUBLIC_ORIGIN || "",
  });

  const remoteSettings = readSettings().remote || {};
  const remotePort = options.remotePort === undefined
    ? (process.env.AGENT_REMOTE_PORT !== undefined ? Number(process.env.AGENT_REMOTE_PORT) : remoteSettings.port)
    : options.remotePort;
  const remoteHost = options.remoteHost || process.env.AGENT_REMOTE_HOST || remoteSettings.host;
  const publicUrl = options.publicUrl || process.env.AGENT_REMOTE_URL || undefined;
  core.remote.setListener(() => startRemoteTransport(core, {
    port: remotePort === undefined ? undefined : Number(remotePort),
    host: remoteHost,
    publicUrl,
  }));
  if (remoteSettings.enabled === true || process.env.AGENT_REMOTE_PORT !== undefined || options.remotePort !== undefined) {
    await core.remote.startListener();
  }

  const stopPairing = watchPairingRequests(core.remote);
  let stopping = false;
  let resolveStopped;
  const stopped = new Promise((resolve) => { resolveStopped = resolve; });

  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`[host] shutting down${signal ? ` (${signal})` : ""}…`);
    stopPairing();
    try { channels.stop(); } catch (error) {
      console.error("[host] channel stop failed:", (error && error.message) || error);
    }
    try {
      if (core.snapshots && core.agent) {
        const written = await core.snapshots.writeAll(core.agent.registry.list());
        if (written.length) console.log(`[host] wrote pause snapshot(s): ${written.join(", ")}`);
      }
    } catch (error) {
      console.error("[host] pause snapshot failed:", (error && error.message) || error);
    }
    try { if (core.remote) await core.remote.stopListener(); } catch (_) {}
    try { if (httpServer && httpServer.close) httpServer.close(); } catch (_) {}
    try { if (core && typeof core.dispose === "function") await core.dispose(); } catch (error) {
      console.error("[host] core dispose failed:", (error && error.message) || error);
    }
    resolveStopped();
  };

  const address = httpServer && typeof httpServer.address === "function" ? httpServer.address() : null;
  const actualHttpPort = address && typeof address === "object" ? address.port : httpPort;
  const status = core.remote.status();
  console.log(`[host] core ready: http=http://127.0.0.1:${actualHttpPort} remote=${status.enabled ? status.url : "off"}`);
  if (status.enabled) {
    console.log(`[host] host key ${status.host.fingerprint}`);
    console.log(`[host] pairing: add by address and approve here, or run remote.pairing.start on the local HTTP port for a code`);
  }
  return {
    core,
    httpServer,
    remoteStatus: () => core.remote.status(),
    shutdown,
    stopped,
  };
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write("usage: node host.js\n\nRuns the agent core headlessly with loopback HTTP and optional remote mTLS. See docs/ops/headless-host.md.\n");
    return null;
  }
  if (argv.length) throw new Error(`unknown argument "${argv[0]}"`);
  const host = await startHost();
  const onSignal = (signal) => { host.shutdown(signal).then(() => process.exit(0)); };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  return host;
}

const invoked = process.argv[1] && /(^|[\\/])host\.js$/.test(process.argv[1]);
if (invoked) {
  main().catch((error) => {
    process.stderr.write(`[host] failed: ${(error && error.stack) || error}\n`);
    process.exit(1);
  });
}

export default { startHost, main, watchPairingRequests };
