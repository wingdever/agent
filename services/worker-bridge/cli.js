#!/usr/bin/env node
"use strict";

// Standalone worker bridge for one worker type. One process owns the
// CodeBuddy ACP sessions for every workspace instance, one shared report
// history and the HTTP/SSE surface the router subscribes to. Account
// isolation is the host's job: run this process under a dedicated OS user.
//
// Usage:
//   node services/worker-bridge/cli.js --worker codebuddy
//   node services/worker-bridge/cli.js --worker codebuddy --port 18871 --quiet

import process from "node:process";

import config from "../../core/config/index.js";
import { startWorkerBridge } from "../../lib/worker-service/runtime.js";
import { openAcpSession } from "../../lib/worker-service/acp-session.js";
import { openChatSession } from "../../lib/worker-service/chat-session.js";

function optionalNumber(value) {
  if (value == null || value === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function parseArgs(argv) {
  const out = { worker: null, host: null, port: null, token: null, quiet: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--quiet") out.quiet = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--worker" || arg === "-w") out.worker = argv[++i];
    else if (arg.startsWith("--worker=")) out.worker = arg.slice("--worker=".length);
    else if (arg === "--host") out.host = argv[++i];
    else if (arg.startsWith("--host=")) out.host = arg.slice("--host=".length);
    else if (arg === "--port") out.port = argv[++i];
    else if (arg.startsWith("--port=")) out.port = arg.slice("--port=".length);
    else if (arg === "--token") out.token = argv[++i];
    else if (arg.startsWith("--token=")) out.token = arg.slice("--token=".length);
    else throw new Error(`unknown argument "${arg}"`);
  }
  return out;
}

const HELP = `usage: node services/worker-bridge/cli.js --worker <type> [--host <addr>] [--port <n>] [--token <t>] [--quiet]

  --worker <type>  worker type from assets/router/workers/<type>.json (e.g. codebuddy)
  --host <addr>  listen address: 127.0.0.1 (local only) or 0.0.0.0 (all interfaces)
  --port <n>     override bridgePort (0 = ephemeral)
  --token <t>    override shared bearer token (WORKER_BRIDGE_TOKEN also works)
  --quiet        only print warnings/errors`;

function stamp() {
  return new Date().toISOString().slice(11, 19);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { process.stdout.write(HELP + "\n"); return; }
  if (!args.worker) throw new Error("--worker is required");

  // The bridge is one process per worker type. Instances are workspaces and
  // are selected per assignment; they do not get their own bridge process.
  const template = config.readWorkerTypeTemplate(args.worker);
  const worker = {
    id: args.worker,
    type: args.worker,
    name: template.name || args.worker,
    description: typeof template.description === "string" ? template.description : "",
    command: template.command,
    args: Array.isArray(template.args) ? template.args.slice() : [],
    env: template.env && typeof template.env === "object" && !Array.isArray(template.env) ? { ...template.env } : {},
    endpoint: typeof template.endpoint === "string" ? template.endpoint : "",
    host: typeof template.host === "string" ? template.host : "127.0.0.1",
    bridgePort: Number.isInteger(template.bridgePort) ? template.bridgePort : 0,
    user: "",
    bridgeToken: "",
  };
  const host = args.host || worker.host || "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "0.0.0.0") {
    throw new Error(`invalid bridge host "${host}" (use 127.0.0.1 or 0.0.0.0)`);
  }
  const port = args.port != null
    ? Number(args.port)
    : (worker.bridgePort || 0);
  if (!Number.isInteger(port) || port < 0) throw new Error(`invalid bridge port "${port}"`);
  const token = args.token || process.env.WORKER_BRIDGE_TOKEN || null;
  const log = args.quiet
    ? () => {}
    : (...parts) => process.stdout.write(`[${stamp()}] ${parts.join(" ")}\n`);

  const bridge = await startWorkerBridge({
    instanceId: worker.id,
    worker,
    host,
    port,
    token,
    log,
    sessionIdleMs: optionalNumber(worker.sessionIdleMs),
    maxSessions: optionalNumber(worker.maxSessions),
    deps: {
      openWorkerSession: openAcpSession,
      openChatSession,
      resolveInstance: (key) => config.findWorker(key),
    },
  });
  log(`[${worker.id}] listening ${host}:${bridge.address.port} (local endpoint ${bridge.url}); Ctrl-C to stop`);

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    log(`[${worker.id}] ${signal}, closing`);
    await bridge.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  await new Promise(() => {});
}

main().catch((err) => {
  process.stderr.write(`[worker-bridge] ${(err && err.stack) || err}\n`);
  process.exit(1);
});
