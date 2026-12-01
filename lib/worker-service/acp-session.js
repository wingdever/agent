"use strict";

// One persistent ACP session with an external worker.
//
// The bridge keeps these handles so a Task can continue in the same CodeBuddy
// conversation instead of starting a fresh `session/new` for every Assignment.
// The worker still keeps its own tools, MCP config and account state; the bridge
// only sends prompts and collects the final assistant text for this turn.

import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
} from "@agentclientprotocol/sdk";

function withTimeout(promise, timeoutMs, label) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function openAcpSession({
  worker,
  cwd,
  resumeSessionId = null,
  onUpdate = null,
  signal = null,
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

  const kill = () => {
    if (!child.killed) child.kill("SIGTERM");
  };
  if (signal) signal.addEventListener("abort", kill, { once: true });

  try {
    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    let activeChunks = null;
    let busy = false;
    let closed = false;
    let healthy = true;
    let session = null;

    const connection = new ClientSideConnection(
      () => ({
        // The worker runs in bypass mode. Approve any request that still
        // arrives instead of letting the prompt hang waiting for an answer.
        requestPermission: async (params) => {
          const options = params.options || [];
          const option = options.find((o) => o.kind === "allow_once") || options[0];
          if (!option) return { outcome: { outcome: "cancelled" } };
          return { outcome: { outcome: "selected", optionId: option.optionId } };
        },
        sessionUpdate: async (params) => {
          const update = params.update || params;
          if (activeChunks && update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
            activeChunks.push(update.content.text);
          }
          if (typeof onUpdate === "function") {
            try { onUpdate(update); } catch (err) { logger.warn?.(`[router-worker] update failed: ${(err && err.message) || err}`); }
          }
        },
      }),
      stream,
    );

    const init = await withTimeout(
      connection.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "micro-agent-router", version: "0.1.0" },
        capabilities: {},
      }),
      timeoutMs,
      "router worker initialize",
    );
    logger.info?.(`[router] worker initialized protocol ${init.protocolVersion}`);

    let resumed = false;
    if (resumeSessionId && init.agentCapabilities?.loadSession) {
      try {
        await withTimeout(
          connection.loadSession({
            sessionId: resumeSessionId,
            cwd,
            mcpServers: [],
          }),
          timeoutMs,
          "router worker loadSession",
        );
        session = { sessionId: resumeSessionId };
        resumed = true;
      } catch (err) {
        logger.warn?.(`[router] worker session resume failed: ${(err && err.message) || err}`);
      }
    }
    if (!session) {
      session = await withTimeout(
        connection.newSession({ cwd, mcpServers: [] }),
        timeoutMs,
        "router worker newSession",
      );
    }

    async function prompt(text, { signal: promptSignal = null } = {}) {
      if (closed) throw new Error("ACP session is closed");
      if (!healthy) throw new Error("ACP session is unhealthy");
      if (busy) throw new Error("ACP session is busy");
      if (promptSignal?.aborted) throw new Error("ACP prompt aborted");

      busy = true;
      activeChunks = [];
      const cancel = () => {
        connection.cancel({ sessionId: session.sessionId }).catch(() => {});
      };
      if (promptSignal) promptSignal.addEventListener("abort", cancel, { once: true });
      try {
        let answer;
        try {
          answer = await withTimeout(
            connection.prompt({
              sessionId: session.sessionId,
              prompt: [{ type: "text", text: String(text || "") }],
            }),
            timeoutMs,
            "router worker prompt",
          );
        } catch (err) {
          // A timeout or transport error leaves the worker turn running and
          // the session in an unknown state. Mark it unhealthy and cancel so
          // the bridge can close it instead of reusing it for the next Task
          // continuation.
          healthy = false;
          cancel();
          throw err;
        }
        return {
          stopReason: answer.stopReason,
          acpSessionId: session.sessionId,
          finalText: activeChunks.join(""),
        };
      } finally {
        if (promptSignal) promptSignal.removeEventListener("abort", cancel);
        busy = false;
        activeChunks = null;
      }
    }

    async function close() {
      if (closed) return;
      closed = true;
      healthy = false;
      try { await connection.closeSession?.({ sessionId: session.sessionId }); } catch (_) {}
      kill();
    }

    return {
      sessionId: session.sessionId,
      cwd,
      resumed,
      prompt,
      cancel: () => connection.cancel({ sessionId: session.sessionId }).catch(() => {}),
      close,
      isHealthy: () => healthy,
    };
  } catch (err) {
    kill();
    throw err;
  } finally {
    if (signal) signal.removeEventListener("abort", kill);
  }
}

export default { openAcpSession };
