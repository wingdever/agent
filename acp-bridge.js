#!/usr/bin/env node
/**
 * ACP bridge: JSON-RPC over stdio on the editor side, host HTTP/SSE on the
 * other. This process owns no core, no store and no agent loop.
 *
 *   editor  --ACP/stdio-->  acp-bridge.js  --host HTTP/SSE-->  host (one core)
 */

import { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import { ndJsonStream } from "@agentclientprotocol/sdk";
import { createAcpServer } from "./core/acp/index.js";
import { HostClient } from "./lib/acp-bridge/host-client.js";

function quietConsole() {
  const write = (...args) => {
    process.stderr.write(args.map((value) => {
      if (typeof value === "string") return value;
      try { return JSON.stringify(value); } catch { return String(value); }
    }).join(" ") + "\n");
  };
  console.log = write;
  console.info = write;
  console.debug = write;
}

function option(argv, name, fallback) {
  const prefix = "--" + name + "=";
  const found = argv.find((arg) => arg.startsWith(prefix));
  if (found) return found.slice(prefix.length);
  const index = argv.indexOf("--" + name);
  if (index >= 0 && argv[index + 1] && !argv[index + 1].startsWith("--")) return argv[index + 1];
  return fallback;
}

function defaultHost(env) {
  const port = env.AGENT_PORT || "18765";
  return "http://127.0.0.1:" + port;
}

export async function runAcpBridge({
  argv = process.argv.slice(2),
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
} = {}) {
  quietConsole();
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stderr.write(
      "usage: node acp-bridge.js [--host http://127.0.0.1:18765] [--token <service-token>]\n" +
      "  --host   running host HTTP endpoint (default: $AGENT_HOST_URL or http://127.0.0.1:$AGENT_PORT)\n" +
      "  --token  service token (default: $AGENT_SERVICE_TOKEN)\n",
    );
    return 0;
  }

  const hostUrl = option(argv, "host", env.AGENT_HOST_URL || defaultHost(env));
  const token = option(argv, "token", env.AGENT_SERVICE_TOKEN || "");
  if (!token) throw new Error("AGENT_SERVICE_TOKEN or --token is required");
  const client = new HostClient({ baseUrl: hostUrl, token });
  // Fail before opening ACP: a bridge without a reachable host must not become
  // a second core. The probe also checks the service token and scopes.
  await client.listSessions({});

  const server = createAcpServer({ backend: client, logger: console });
  const stream = ndJsonStream(Writable.toWeb(stdout), Readable.toWeb(stdin));
  const connection = server.app.connect(stream);
  process.stderr.write("[acp-bridge] listening on stdio; host " + hostUrl + "\n");
  try {
    await connection.closed;
  } finally {
    try { await server.dispose(); } catch (_) {}
  }
  return 0;
}

const isMain = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMain) {
  runAcpBridge().then((code) => {
    process.exitCode = code || 0;
  }).catch((error) => {
    process.stderr.write("[acp-bridge] fatal: " + ((error && error.message) || String(error)) + "\n");
    process.exitCode = 1;
  });
}

export default runAcpBridge;
