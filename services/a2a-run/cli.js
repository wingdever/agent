#!/usr/bin/env node
"use strict";

// Standalone A2A service CLI. It owns one instance and never creates a core:
//
//   node services/a2a-run/cli.js --instance=main-agent
 //
// The service stores tasks, exposes AgentCard/JSON-RPC and an internal SSE
// stream. A separately running core attaches with core/a2a/listen.js.

import process from "node:process";
import { startA2AService } from "../../lib/a2a-service/runtime.js";

function parseArgs(argv) {
  const out = { instance: null, config: null, host: null, port: null, quiet: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--quiet" || arg === "-q") out.quiet = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--instance" || arg === "-i") out.instance = argv[++i];
    else if (arg.startsWith("--instance=")) out.instance = arg.slice("--instance=".length);
    else if (arg === "--config" || arg === "-C") out.config = argv[++i];
    else if (arg.startsWith("--config=")) out.config = arg.slice("--config=".length);
    else if (arg === "--host") out.host = argv[++i];
    else if (arg.startsWith("--host=")) out.host = arg.slice("--host=".length);
    else if (arg === "--port" || arg === "-p") out.port = argv[++i];
    else if (arg.startsWith("--port=")) out.port = arg.slice("--port=".length);
    else throw new Error(`unknown argument "${arg}"`);
  }
  return out;
}

const HELP = `usage: node services/a2a-run/cli.js --instance <instance-id> [--config <file>] [--host <host>] [--port <port>] [--quiet]

  --instance <id>  which instance from user/a2a.json to start
  --config <file>  read another a2a.json (tests / alternate deployments)
  --host <host>    override the configured bind host
  --port <port>    override the configured bind port (0 picks an ephemeral port)
  --quiet          only print warnings/errors`;

function makeLogger(quiet) {
  return (line) => {
    if (!quiet) process.stderr.write(line + "\n");
  };
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(HELP + "\n");
    return null;
  }
  if (!args.instance) throw new Error("--instance is required");
  let port = null;
  if (args.port != null) {
    port = Number(args.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`invalid port "${args.port}"`);
    }
  }
  const service = await startA2AService({
    instanceId: args.instance,
    configFile: args.config || null,
    host: args.host || null,
    port,
    log: makeLogger(args.quiet),
  });

  const address = service.address;
  process.stderr.write(`[a2a] listening on ${address.baseUrl}/a2a/${service.instance.id}\n`);
  process.stderr.write(`[a2a] card: ${address.baseUrl}/a2a/${service.instance.id}/agent-card.json\n`);

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    try { await service.stop(); } catch (_) {}
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return service;
}

const invoked = process.argv[1] && /a2a-run\.js$/.test(process.argv[1]);
if (invoked) {
  main().catch((error) => {
    process.stderr.write(`[a2a] failed: ${(error && error.stack) || error}\n`);
    process.exit(1);
  });
}

// Name used by the design doc and the compatibility entry point.
export async function runA2AService(argv = process.argv.slice(2)) {
  return main(argv);
}

export default { main, runA2AService };
