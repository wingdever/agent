/**
 * ACP (Agent Client Protocol) edge adapter.
 *
 * This module owns protocol translation only. It never imports core services,
 * storage or agent loops: a backend supplies the session/chat/interaction
 * operations. Production passes an HTTP HostClient (`acp-bridge.js`); tests
 * and the legacy direct path pass `{ core }`, which is wrapped by
 * `createDirectBackend`.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  agent as createAcpAgentApp,
  methods,
  PROTOCOL_VERSION,
  RequestError,
} from "@agentclientprotocol/sdk";
import { createDirectBackend } from "./direct.js";

const ACP_AGENT_NAME = "micro-agent";
const ACP_AGENT_VERSION = "0.1.0";

function invalid(message, data) {
  return RequestError.invalidParams(data, message);
}

function requestErrorFor(error, fallback) {
  const message = (error && error.message) || String(error || fallback);
  return error && error.code === "invalid_params"
    ? invalid(message)
    : RequestError.internalError(undefined, message);
}

function promptText(prompt) {
  if (!Array.isArray(prompt) || prompt.length === 0) {
    throw invalid("prompt must contain at least one content block");
  }
  const parts = [];
  for (const block of prompt) {
    if (block && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
      continue;
    }
    throw invalid("only text prompt blocks are supported by this adapter");
  }
  const text = parts.join("\n").trim();
  if (!text) throw invalid("prompt text is empty");
  return text;
}

function parseArguments(value) {
  if (typeof value !== "string") return value ?? {};
  try {
    return JSON.parse(value);
  } catch {
    return { raw: value };
  }
}

function timestamp(value) {
  if (!value) return null;
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return text;
  return text.replace(" ", "T") + "Z";
}

function stopReasonFor(status, reason) {
  if (status === "failed") return "refusal";
  if (reason === "truncated") return "max_tokens";
  return "end_turn";
}

/**
 * Create the ACP app and its session table.
 *
 * `backend` is the preferred production path. `core` is kept for direct
 * in-process use by tests and the old embedding API; it must not be used by
 * `acp-bridge.js`.
 */
export function createAcpServer({ core, backend, logger = console, name = ACP_AGENT_NAME } = {}) {
  const host = backend || (core ? createDirectBackend(core, { logger }) : null);
  if (!host) throw new Error("createAcpServer requires a backend or core");

  const sessions = new Map(); // ACP session id -> record
  let connection = null;
  let closed = false;

  const app = createAcpAgentApp({ name })
    .onConnect((conn) => {
      connection = conn;
      conn.closed.finally(() => {
        closed = true;
        connection = null;
        for (const record of sessions.values()) {
          if (record.active) Promise.resolve(host.cancel({ sessionId: record.sessionId })).catch(() => {});
        }
      }).catch(() => {});
    })
    .onRequest(methods.agent.initialize, () => {
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          sessionCapabilities: { list: {}, resume: {}, close: {} },
        },
        authMethods: [],
        agentInfo: { name: ACP_AGENT_NAME, version: ACP_AGENT_VERSION },
      };
    })
    .onRequest(methods.agent.authenticate, () => ({}))
    .onRequest(methods.agent.session.new, async ({ params }) => {
      if (Array.isArray(params?.additionalDirectories) && params.additionalDirectories.length > 0) {
        throw invalid("additionalDirectories is not supported");
      }
      if (Array.isArray(params?.mcpServers) && params.mcpServers.length > 0) {
        throw invalid("MCP servers are not supported by this adapter");
      }
      try {
        const created = await host.createSession({
          cwd: params?.cwd,
          title: "ACP " + path.basename(String(params?.cwd || "")),
        });
        const record = makeRecord(created.sessionId, created.cwd);
        sessions.set(record.sessionId, record);
        return { sessionId: record.sessionId };
      } catch (error) {
        throw requestErrorFor(error, "session/new failed");
      }
    })
    .onRequest(methods.agent.session.list, async ({ params }) => {
      try {
        const rows = await host.listSessions({ cwd: params?.cwd });
        return {
          sessions: (rows || []).map((row) => ({
            sessionId: String(row.sessionId),
            cwd: row.cwd,
            title: row.title || null,
            updatedAt: timestamp(row.updatedAt),
          })),
        };
      } catch (error) {
        throw requestErrorFor(error, "session/list failed");
      }
    })
    .onRequest(methods.agent.session.resume, async ({ params }) => {
      const acpSessionId = String(params?.sessionId || "");
      if (!acpSessionId) throw invalid("sessionId is required");
      if (sessions.has(acpSessionId)) throw invalid("session is already active: " + acpSessionId);
      try {
        const row = await host.getSession({ sessionId: acpSessionId, cwd: params?.cwd });
        const record = makeRecord(row.sessionId, row.cwd);
        sessions.set(record.sessionId, record);
        return {};
      } catch (error) {
        throw requestErrorFor(error, "session/resume failed");
      }
    })
    .onRequest(methods.agent.session.close, async ({ params }) => {
      const acpSessionId = String(params?.sessionId || "");
      try {
        await host.closeSession({ sessionId: acpSessionId });
      } catch (error) {
        logger.warn?.("[acp] session close failed: " + ((error && error.message) || error));
      }
      sessions.delete(acpSessionId);
      return {};
    })
    .onRequest(methods.agent.session.prompt, async ({ params }) => {
      const acpSessionId = String(params?.sessionId || "");
      const record = sessions.get(acpSessionId);
      if (!record) throw invalid("unknown session: " + acpSessionId);
      if (record.active) throw invalid("a prompt turn is already active");
      const text = promptText(params?.prompt);
      record.active = true;
      record.cancelled = false;
      record.stopReason = "end_turn";
      record.messageId = "msg-" + randomUUID();
      const turn = { sessionId: acpSessionId, record };
      try {
        const result = await host.prompt({
          sessionId: record.sessionId,
          text,
          onEvent: (event) => handleEvent(turn, event),
        });
        if (result?.queued) throw new Error("agent accepted the prompt as a queued turn");
        await record.updateChain;
        return { stopReason: record.cancelled ? "cancelled" : record.stopReason };
      } catch (error) {
        logger.error?.("[acp] prompt failed: " + ((error && error.message) || String(error)));
        throw requestErrorFor(error, "session/prompt failed");
      } finally {
        record.active = false;
      }
    })
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      const acpSessionId = String(params?.sessionId || "");
      const record = sessions.get(acpSessionId);
      if (!record) return;
      record.cancelled = true;
      Promise.resolve(host.cancel({ sessionId: record.sessionId })).catch((error) => {
        logger.warn?.("[acp] session cancel failed: " + ((error && error.message) || error));
      });
    });

  function makeRecord(sessionId, cwd) {
    return {
      sessionId: String(sessionId),
      cwd,
      active: false,
      cancelled: false,
      stopReason: "end_turn",
      messageId: null,
      updateChain: Promise.resolve(),
    };
  }

  function update(record, payload) {
    const send = () => {
      if (!connection) return;
      return connection.client.notify(methods.client.session.update, {
        sessionId: record.sessionId,
        update: payload,
      }).catch((err) => logger.warn?.("[acp] session/update failed: " + ((err && err.message) || String(err))));
    };
    record.updateChain = record.updateChain.then(send, send);
    return record.updateChain;
  }

  function handleEvent(turn, event) {
    if (!event || !event.type) return;
    const record = turn.record;
    switch (event.type) {
      case "token":
        if (event.delta) update(record, {
          sessionUpdate: "agent_message_chunk",
          messageId: record.messageId,
          content: { type: "text", text: event.delta },
        });
        break;
      case "reasoning":
        if (event.delta) update(record, {
          sessionUpdate: "agent_thought_chunk",
          messageId: record.messageId,
          content: { type: "text", text: event.delta },
        });
        break;
      case "tool_call":
        update(record, {
          sessionUpdate: "tool_call",
          toolCallId: event.id,
          title: event.name,
          kind: "other",
          status: "in_progress",
          rawInput: parseArguments(event.arguments),
        });
        break;
      case "tool_result":
        update(record, {
          sessionUpdate: "tool_call_update",
          toolCallId: event.id,
          status: event.isError ? "failed" : "completed",
          content: event.content ? [{ type: "content", content: { type: "text", text: String(event.content) } }] : undefined,
        });
        break;
      case "approval-request":
        if (event.id != null && event.permission === "ask") {
          void requestPermission(record, event);
        }
        break;
      case "ask-user-question":
        // ACP has no standard user-question request; fail closed with empty
        // selections instead of leaving the turn suspended forever.
        if (event.id != null) {
          void host.respond({ id: event.id, kind: "question", answers: [] }).catch((error) => {
            logger.warn?.("[acp] question response failed: " + ((error && error.message) || error));
          });
        }
        break;
      case "plan-review":
        // ACP has no standard plan-review request either. A plan is the agent's
        // own proposal, not a tool capability, so accept it and keep the turn
        // moving; permission for tools remains a separate request.
        if (event.id != null) {
          void host.respond({ id: event.id, kind: "planReview", payload: { approved: true } }).catch((error) => {
            logger.warn?.("[acp] plan review response failed: " + ((error && error.message) || error));
          });
        }
        break;
      case "turn-end":
        record.stopReason = stopReasonFor(event.status, event.reason);
        break;
      default:
        break;
    }
  }

  async function requestPermission(record, event) {
    const toolCall = {
      toolCallId: String(event.callId ?? event.id),
      title: event.name || "tool",
      kind: "other",
      status: "pending",
      rawInput: parseArguments(event.arguments),
    };
    const options = [
      { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
      { optionId: "reject-once", name: "Reject", kind: "reject_once" },
    ];
    try {
      if (!connection) throw new Error("ACP connection is closed");
      const response = await connection.client.request(methods.client.session.requestPermission, {
        sessionId: record.sessionId,
        toolCall,
        options,
      });
      const selected = response?.outcome?.outcome === "selected" ? response.outcome.optionId : null;
      await host.respond({
        id: event.id,
        kind: "approval",
        decision: selected === "allow-once" ? "approve" : "deny",
      });
    } catch (err) {
      logger.warn?.("[acp] permission request failed: " + ((err && err.message) || String(err)));
      try {
        await host.respond({ id: event.id, kind: "approval", decision: "deny" });
      } catch (error) {
        logger.warn?.("[acp] permission deny failed: " + ((error && error.message) || error));
      }
    }
  }

  async function dispose() {
    for (const record of sessions.values()) {
      if (record.active) {
        try { await host.cancel({ sessionId: record.sessionId }); } catch (_) {}
      }
      try { await host.closeSession({ sessionId: record.sessionId }); } catch (_) {}
    }
    sessions.clear();
  }

  return {
    app,
    sessions,
    dispose,
    get connection() { return connection; },
    get closed() { return closed; },
  };
}

export default createAcpServer;
