"use strict";

// Chat-domain commands. Both stream events; the transport appends the final
// result event after the handler returns.

import path from "path";
import { PROJECT_ROOT } from "./../../../lib/paths/index.js";
import { loadAgentProfile, chatOptions } from "./../../../lib/agent-profile/index.js";

const anyId = { oneOf: [{ type: "string" }, { type: "number" }] };

const chatSendParams = {
  type: "object",
  properties: {
    messages: { type: "array", items: { type: "object" } },
    sessionId: anyId,
    mode: { enum: ["bare", "persisted"] },
    stream: { type: "boolean" },
    autonomy: { type: "string" },
    activity: { type: "string" },
    references: { type: "array" },
    effort: { oneOf: [{ type: "string" }, { type: "null" }] },
    toolNames: { type: "array", items: { type: "string" } },
    cwd: { type: "string" },
    contextMessages: { type: "array" },
    model: { type: "string" },
    inputSource: { type: "string" },
    agentId: { type: "string" },
  },
  additionalProperties: false,
};

const chatCompactParams = {
  type: "object",
  properties: {
    session_id: anyId,
    model: { type: "string" },
  },
  required: ["session_id"],
  additionalProperties: false,
};

export default function defineChatCommands(rpc, { agentsDir = path.join(PROJECT_ROOT, "agents") } = {}) {
  rpc.define({
    name: "chat.send",
    params: chatSendParams,
    streaming: true,
    // The cursor: the session of this turn becomes the default for later calls
    // that omit sessionId.
    handler: async (core, params, { onEvent, uiId } = {}) => {
      const ctx = Object.assign({}, params);
      const resumeTail = !Array.isArray(params.messages);
      if (resumeTail) {
        if (params.sessionId == null) throw new Error("messages is required when sessionId is omitted");
        const session = await core.store.run("session.get", { id: params.sessionId });
        if (!session) throw new Error("session not found: " + params.sessionId);
        if (session.deleted_at != null || session.discarded_at != null) {
          throw new Error("session is deleted or discarded: " + params.sessionId);
        }
        ctx.resumeTail = true;
      }
      if (params.agentId) {
        // A preset is resolved on the server: the caller picks an id, never the
        // persona/tool whitelist/hooks. Model and effort may still be overridden
        // for the session (e.g. by the composer's selectors).
        const profile = loadAgentProfile(params.agentId, { agentsDir });
        const options = chatOptions(profile);
        ctx.profile = profile;
        ctx.profileId = profile.id;
        ctx.profileSource = profile.source;
        ctx.identity = options.identity !== undefined ? options.identity : "";
        ctx.persona = options.persona !== undefined ? options.persona : "";
        ctx.instructions = options.instructions !== undefined ? options.instructions : "";
        // `all` omits toolNames on purpose: clearing the caller field lets the
        // runtime select the default-visible set at turn start.
        if (options.toolNames === undefined) delete ctx.toolNames;
        else ctx.toolNames = options.toolNames;
        ctx.loops = profile.hooks.mode === "none" ? [] : profile.hooks.entries.slice();
        if (options.translate !== undefined) ctx.translate = options.translate;
        if (ctx.model === undefined && options.model !== undefined) ctx.model = options.model;
        if (ctx.effort === undefined && options.effort !== undefined) ctx.effort = options.effort;
        if (ctx.stream === undefined && options.stream !== undefined) ctx.stream = options.stream;
      }
      const sessionId = () => params.sessionId ?? core.agent.registry?.current?.sessionId ?? null;
      const broadcast = (event) => {
        const sid = sessionId();
        if (sid != null) core.sessionEvents.publish(sid, event, uiId || null);
      };
      const user = (Array.isArray(params.messages) ? params.messages : [])
        .filter((m) => m && m.role === "user").pop();
      if (user && sessionId() != null) {
        broadcast({
          type: "message",
          session_id: sessionId(),
          role: "user",
          content: user.content,
          origin: uiId || null,
        });
      }
      try {
        const result = await core.agent.chat(Object.assign(ctx, {
          onEvent: (event) => {
            onEvent(event);
            broadcast(event);
          },
        }));
        const sid = sessionId();
        if (sid != null && result && typeof result === "object") {
          const tail = await core.store.run("session.tail", { session_id: sid }).catch(() => null);
          if (tail) return Object.assign({}, result, tail);
        }
        return result;
      } finally {
        const sid = sessionId();
        if (sid != null) {
          core.sessionEvents.publishSessionRow(
            await core.store.run("session.get", { id: sid }).catch(() => null)
          );
        }
      }
    },
  });

  rpc.define({
    name: "chat.stop",
    params: {
      type: "object",
      properties: { payload: { type: "object", properties: { session_id: anyId }, required: ["session_id"] } },
      required: ["payload"],
      additionalProperties: false,
    },
    handler: (core, params) => {
      const agent = core.agent.get(params.payload.session_id);
      return { cancelled: agent ? agent.interrupt() === true : false };
    },
  });

  rpc.define({
    name: "chat.compact",
    params: chatCompactParams,
    streaming: true,
    handler: (core, params, { onEvent }) =>
      core.agent.compactSession({ sessionId: params.session_id, model: params.model, onEvent }),
  });
};
