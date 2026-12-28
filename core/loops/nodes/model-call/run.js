"use strict";

// Node model-call: one model request plus its step lifecycle, overflow retry,
// assistant persistence and token anchor.
import compaction from "./../../../compaction.js";
import planMode from "./../../plan-mode.js";
import { TurnError } from "./../../../turn-error.js";
import { StepState } from "./../../../memory/index.js";

// Every input must carry its producer; an unlabeled input is the human's, and
// nothing else may borrow that grant (docs/agents/goal.md §4).
function resolveInputSource(ctx) {
  return ctx.input && ctx.input.source != null ? ctx.input.source : "user";
}

export default async function run(input, ctx) {
  const { agent, services, session, request } = ctx;
  const persist = session.persist;
  const r = ctx.turn.steps;
  ctx.turn.steps = r + 1;

  const group = persist
    ? (r === 0 ? ctx.turn.group : await services.store.run("group.next", { group: ctx.turn.group }))
    : null;
  if (persist) ctx.turn.group = group;
  const step = persist ? { id: null, seq: group.stepSeq } : null;
  ctx.step = new StepState({ row: step });
  // The instance keeps the step a pause is pinned to; a later continue reopens
  // exactly this group (docs/runtime/turn-pause.md §4.5).
  if (agent.pause) agent._pauseStep = step ? { id: null, seq: step.seq } : null;
  const nextSeq = () => ctx.step.nextSeq();
  ctx.nextSeq = nextSeq;
  if (r > 0) ctx.emit({ type: "step-start", seq: r });

  // nextStep inputs claimed by pre-step are persisted with this step before
  // the assistant response, so replay and the live request share one prefix.
  if (persist && ctx.pendingStepMessages && ctx.pendingStepMessages.length) {
    for (const item of ctx.pendingStepMessages) {
      try {
        const row = await services.store.run("message.add", {
          session_id: session.id,
          group,
          role: "user",
          content: item.content,
          source: item.source,
        });
        if (item.source === "subagent-settle" && services.subagents && typeof services.subagents.linkSettlement === "function") {
          await services.subagents.linkSettlement({ inboxId: item.id, messageId: row.id });
        }
      } catch (e) {
        ctx.emit({ type: "error", error: "persist next-step message failed: " + (e.message || e) });
      }
    }
  }
  ctx.pendingStepMessages = [];

  // r=0: persist system / catalog / user before the request. A resumed tail
  // already holds its user message at the tail, so only the new assistant chain
  // is appended. Persistence failures only warn; the model response is usable.
  if (persist && r === 0) {
    try {
      if (ctx.systemIsNew) {
        await services.store.run("message.add", { session_id: session.id, group, role: "system", content: ctx.system });
        if (ctx.catalogMsg) {
          await services.store.run("message.add", { session_id: session.id, group, role: "user", content: ctx.catalogMsg.content });
        }
      }
      if (!ctx.resumeTail) {
        const userContent = typeof ctx.pendingUser.content === "string"
          ? ctx.pendingUser.content
          : JSON.stringify(ctx.pendingUser.content);
        await services.store.run("message.add", {
          session_id: session.id,
          group,
          role: "user",
          content: userContent,
          source: resolveInputSource(ctx),
        });
      }
    } catch (e) {
      ctx.emit({ type: "error", error: "persist step-0 messages failed: " + (e.message || e) });
    }
    ctx.step.userPersisted = true;
  }

  // The turn's claim (set by the turn source that opened it) becomes durable
  // right after the opening input, before the model request: a source's round
  // is counted once, and a failure ends the turn instead of being swallowed
  // (docs/agents/lifecycle.md §2.5).
  const claim = agent.turn && agent.turn.claim;
  if (claim && typeof claim.accept === "function") {
    try {
      await claim.accept();
    } catch (e) {
      throw new TurnError("claim-failed", "the turn source's claim could not be persisted: " + (e.message || e));
    }
  }

  // Deferred plan-mode switch notices are appended to the live conv and
  // persisted so replay sees the same transition.
  for (const notice of agent.takePlanNotices()) {
    request.messages.push({ role: "user", content: notice });
    if (persist && step) {
      try {
        await services.store.run("message.add", { session_id: session.id, group, role: "user", content: notice });
      } catch (e) {
        ctx.emit({ type: "error", error: "persist plan-mode notice failed: " + (e.message || e) });
      }
    }
  }

  // Instructions deferred by tools in the previous step (the goal tools' closing
  // wrap-up). They ride in the live request only; they are not persisted.
  const deferred = agent.turn && Array.isArray(agent.turn.deferred) ? agent.turn.deferred : null;
  if (deferred && deferred.length) {
    request.messages.push(...deferred.splice(0));
  }

  let header = request.header || ctx.system;
  request.messages[0].content = header;
  let answer;
  let overflowRetried = false;
  for (;;) {
    try {
      answer = await services.model.stream({
        messages: request.messages,
        toolDefs: request.toolDefs,
        model: request.model,
        baseUrl: request.baseUrl,
        apiKey: request.apiKey,
        effort: request.effort,
        onEvent: ctx.emit,
        sessionId: session.id,
        stream: request.stream,
      });
      break;
    } catch (err) {
      const text = String((err && err.message) || err);
      if (!overflowRetried && persist && compaction.isContextOverflowError(text)) {
        overflowRetried = true;
        ctx.emit({ type: "compaction", phase: "overflow", trigger: "context-overflow" });
        let recovered = { changed: false };
        try {
          recovered = await services.context.maybeCompactStep({
            sessionId: session.id,
            conv: request.messages,
            system: header,
            toolDefs: request.toolDefs,
            model: request.model,
            trigger: "context-overflow",
            pending: ctx.pendingTurnMessages,
            onEvent: ctx.emit,
          });
        } catch (recoveryError) {
          console.warn("[compaction] overflow recovery failed:", (recoveryError && recoveryError.message) || recoveryError);
        }
        if (recovered.changed) {
          request.messages = recovered.conv;
          header = ctx.system + (agent.planPolicyActive() ? "\n\n" + planMode.POLICY : "");
          request.header = header;
          request.messages[0].content = header;
          continue;
        }
      }
      throw new TurnError("model-request-error", text);
    }
  }

  const message = {
    role: "assistant",
    content: answer.content,
    reasoning_content: answer.reasoning_content,
    tool_calls: answer.tool_calls,
    finish_reason: answer.finish_reason,
  };

  if (persist) {
    await services.context.recordTokenAnchor({
      sessionId: session.id,
      model: request.model,
      system: header,
      tools: request.toolDefs,
      messages: request.messages.slice(1),
      assistant: services.context.cleanMessage(message),
      usage: answer.usage,
    });
  }
  request.messages.push(message);
  ctx.step.response = message;

  const callIds = ctx.step.callIds;
  if (persist) {
    try {
      ctx.step.assistantMsg = await services.store.run("message.add", {
        session_id: session.id,
        group,
        role: "assistant",
        content: message.content || "",
        thought: message.reasoning_content || "",
      });
      if (agent.pause) agent._pauseStep = { id: group.stepId, seq: group.stepSeq };
      if (message.tool_calls) {
        for (let i = 0; i < message.tool_calls.length; i++) {
          const tc = message.tool_calls[i];
          let args = {};
          try { args = JSON.parse((tc.function && tc.function.arguments) || "{}"); } catch (_) { args = {}; }
          const call = await services.store.run("call.add", {
            reply_id: ctx.step.assistantMsg.id,
            seq: i,
            name: (tc.function && tc.function.name) || "unknown",
            category: (services.tools.get(tc.function && tc.function.name) || {}).type || "unknown",
            call_id: tc.id,
            arguments: (tc.function && tc.function.arguments) || "{}",
            status: "pending",
          });
          callIds.push(call.id);
        }
      }
    } catch (e) {
      ctx.emit({ type: "error", error: "persist assistant failed: " + (e.message || e) });
    }
  }

  // A pause request that arrived while the request was in flight is honoured
  // now, before any tool runs (docs/runtime/turn-pause.md §1.1). A response
  // without tool calls ends the turn anyway, so the request is simply cleared.
  if (!ctx.bare && agent.pause.requested) {
    if (message.tool_calls && message.tool_calls.length > 0) return { output: message, next: "turn-pause" };
    agent.pause.requested = false;
  }

  return { output: message, next: "tool-execute" };
};
