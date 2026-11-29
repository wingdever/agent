#!/usr/bin/env node
"use strict";

// Standalone worker bridge for one worker instance. One process owns one
// external worker (CodeBuddy over ACP), its report history and the HTTP/SSE
// surface the router subscribes to. Account isolation is the host's job:
// run this process under a dedicated OS user (systemd User=).
//
// Usage:
//   node worker-bridge.js --worker codebuddy/default
//   node worker-bridge.js --worker codebuddy/review --port 18871 --quiet

import process from "node:process";

import config from "./core/config/index.js";
import { startWorkerBridge } from "./lib/worker-service/runtime.js";
import { createReportServer } from "./core/router/report-server.js";
import { runWorker } from "./core/router/acp-client.js";
import { openChatSession } from "./core/router/chat-session.js";

function parseArgs(argv) {
  const out = { worker: null, port: null, token: null, quiet: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--quiet") out.quiet = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--worker" || arg === "-w") out.worker = argv[++i];
    else if (arg.startsWith("--worker=")) out.worker = arg.slice("--worker=".length);
    else if (arg === "--port") out.port = argv[++i];
    else if (arg.startsWith("--port=")) out.port = arg.slice("--port=".length);
    else if (arg === "--token") out.token = argv[++i];
    else if (arg.startsWith("--token=")) out.token = arg.slice("--token=".length);
    else throw new Error(`unknown argument "${arg}"`);
  }
  return out;
}

const HELP = `usage: node worker-bridge.js --worker <type/instance> [--port <n>] [--token <t>] [--quiet]

  --worker <id>  worker instance from user/router/workers/<type>/<instance>.json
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

  const workers = config.readWorkersRaw();
  const worker = workers.find((entry) => entry.id === args.worker)
    || workers.find((entry) => entry.instance === args.worker);
  if (!worker) {
    throw new Error(`unknown worker "${args.worker}" (configured: ${workers.map((w) => w.id).join(", ")})`);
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
    port,
    token,
    log,
    deps: { createReportServer, runWorker, openChatSession },
  });
  log(`[${worker.id}] endpoint ${bridge.url}; Ctrl-C to stop`);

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
