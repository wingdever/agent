"use strict";

// A persistent ACP session for human↔worker conversation. Unlike runWorker,
// the child process stays alive across multiple prompts until close(). Each
// sessionUpdate is projected to a chat fact and handed to onUpdate.

import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
} from "@agentclientprotocol/sdk";
import { projectUpdate } from "../../lib/worker-driver/progress.js";

export async function openChatSession({
  worker,
  cwd,
  mcpUrl = null,
  token = null,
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
  child.stderr.on("data", (chunk) => logger.warn?.(`[chat-worker] ${chunk}`));

  const cleanup = () => {
    if (!child.killed) child.kill("SIGTERM");
  };

  try {
    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    const connection = new ClientSideConnection(
      () => ({
        requestPermission: async (params) => {
          const options = params.options || [];
          const option = options.find((o) => o.kind === "allow_once") || options[0];
          if (!option) return { outcome: { outcome: "cancelled" } };
          return { outcome: { outcome: "selected", optionId: option.optionId } };
        },
        sessionUpdate: async (params) => {
          const update = params.update || params;
          if (typeof onUpdate === "function") {
            const fact = projectUpdate(update);
            if (fact) onUpdate(fact);
          }
        },
      }),
      stream,
    );

    await connection.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: "micro-agent-router", version: "0.1.0" },
      capabilities: {},
    });
    const mcpServers = mcpUrl
      ? [{
          type: "http",
          name: "router",
          url: mcpUrl,
          headers: [{ name: "Authorization", value: `Bearer ${token}` }],
        }]
      : [];
    const session = await connection.newSession({ cwd, mcpServers });
    let closed = false;

    async function prompt(text) {
      if (closed) throw new Error("chat session is closed");
      let timer;
      try {
        const answer = await Promise.race([
          connection.prompt({ sessionId: session.sessionId, prompt: [{ type: "text", text: String(text || "") }] }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("chat prompt timed out")), timeoutMs);
          }),
        ]);
        return { stopReason: answer.stopReason };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function close() {
      if (closed) return;
      closed = true;
      try { await connection.closeSession?.({ sessionId: session.sessionId }); } catch (_) {}
      cleanup();
    }

    return { sessionId: session.sessionId, prompt, close };
  } catch (err) {
    cleanup();
    throw err;
  }
}
