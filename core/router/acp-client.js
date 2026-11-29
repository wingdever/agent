"use strict";

// ACP client for one external worker. It starts the worker's configured ACP
// server, mounts the router's loopback MCP server through session/new, drives
// one prompt turn, and returns the stop reason. The worker's report arrives
// through router_report while the turn runs; nothing here writes to the store.

import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
} from "@agentclientprotocol/sdk";
import { projectUpdate } from "../../lib/worker-driver/progress.js";

export async function runWorker({
  worker,
  cwd,
  mcpUrl,
  token,
  prompt,
  signal,
  onUpdate = null,
  logger = console,
  timeoutMs = 30 * 60 * 1000,
} = {}) {
  if (!worker || typeof worker.command !== "string" || !worker.command.trim()) {
    throw new Error("worker command is required");
  }
  const child = spawn(
    worker.command,
    Array.isArray(worker.args) ? worker.args : [],
    {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...(worker.env || {}) },
    },
  );
  child.stderr.on("data", (chunk) => logger.warn?.(`[router-worker] ${chunk}`));

  let timer;
  const abort = () => {
    if (!child.killed) child.kill("SIGTERM");
  };
  if (signal) signal.addEventListener("abort", abort, { once: true });

  try {
    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    const chunks = [];
    const connection = new ClientSideConnection(
      () => ({
        // The worker runs in bypass mode. Approve any request that still
        // arrives instead of letting the turn hang waiting for an answer.
        requestPermission: async (params) => {
          const options = params.options || [];
          const option = options.find((o) => o.kind === "allow_once") || options[0];
          if (!option) return { outcome: { outcome: "cancelled" } };
          return { outcome: { outcome: "selected", optionId: option.optionId } };
        },
        sessionUpdate: async (params) => {
          const update = params.update || params;
          if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
            chunks.push(update.content.text);
          }
          if (typeof onUpdate === "function") {
            const fact = projectUpdate(update);
            if (fact) onUpdate(fact);
          }
        },
      }),
      stream,
    );

    const result = await Promise.race([
      (async () => {
        const init = await connection.initialize({
          protocolVersion: PROTOCOL_VERSION,
          clientInfo: { name: "micro-agent-router", version: "0.1.0" },
          capabilities: {},
        });
        logger.info?.(`[router] worker initialized protocol ${init.protocolVersion}`);
        const session = await connection.newSession({
          cwd,
          mcpServers: [
            {
              type: "http",
              name: "router",
              url: mcpUrl,
              headers: [{ name: "Authorization", value: `Bearer ${token}` }],
            },
          ],
        });
        const answer = await connection.prompt({
          sessionId: session.sessionId,
          prompt: [{ type: "text", text: prompt }],
        });
        return { stopReason: answer.stopReason, acpSessionId: session.sessionId, agentTail: chunks.join("") };
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("router worker timed out")), timeoutMs);
      }),
    ]);
    return result;
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", abort);
    abort();
  }
}
