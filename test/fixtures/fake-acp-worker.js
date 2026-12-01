"use strict";

// A minimal ACP agent used by tests. It speaks newline-delimited JSON-RPC over
// stdin/stdout and keeps one in-process session so tests can verify that two
// prompts share the same process/session without needing a CodeBuddy login.
//
// It deliberately validates `mcpServers` as an array: the bridge must send
// `[]`, never inject a server.

import readline from "node:readline";

const sessions = new Map();
let nextSession = 1;
let turns = 0;

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function result(id, value) { send({ jsonrpc: "2.0", id, result: value }); }

function error(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function requireMcpArray(params) {
  if (!Array.isArray(params?.mcpServers)) {
    throw { code: -32602, message: "mcpServers expected array" };
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch (_) { return; }
  const { id, method, params } = message;

  try {
    if (method === "initialize") {
      result(id, {
        protocolVersion: params?.protocolVersion || 1,
        agentCapabilities: { loadSession: true },
      });
      return;
    }
    if (method === "session/new") {
      requireMcpArray(params);
      const sessionId = `fake-session-${nextSession++}`;
      sessions.set(sessionId, { cwd: params?.cwd || null });
      result(id, { sessionId });
      return;
    }
    if (method === "session/load") {
      requireMcpArray(params);
      const sessionId = String(params?.sessionId || "");
      if (!sessionId) throw { code: -32602, message: "sessionId is required" };
      sessions.set(sessionId, { cwd: params?.cwd || null });
      result(id, {});
      return;
    }
    if (method === "session/prompt") {
      const sessionId = String(params?.sessionId || "");
      if (!sessions.has(sessionId)) throw { code: -32000, message: "session not found" };
      const text = Array.isArray(params?.prompt)
        ? params.prompt.map((part) => part?.text || "").join("")
        : String(params?.prompt || "");
      if (text.includes("__fail__")) {
        error(id, -32000, "fake prompt failure");
        return;
      }
      turns += 1;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `turn ${turns}: ${text}` },
          },
        },
      });
      result(id, { stopReason: "end_turn" });
      return;
    }
    if (method === "session/cancel") return;
    if (method === "session/close") {
      sessions.delete(String(params?.sessionId || ""));
      result(id, {});
      return;
    }
    if (id != null) error(id, -32601, `unknown method: ${method}`);
  } catch (err) {
    error(id, err?.code || -32603, err?.message || String(err));
  }
});
