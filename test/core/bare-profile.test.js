"use strict";

// Bare is a NodeGraph execution profile, not a second loop:
//   no persistence, no tools, one model request, per-turn system prompt,
//   translation hooks on, no system-prompt/step-start/inbox events.

import { test } from "node:test";
import assert from "node:assert/strict";
import nodeGraph from "../../core/loops/node-graph.js";
const { NodeGraphEngine } = nodeGraph;
import { Agent } from "../../core/memory/index.js";
import { AgentRuntime } from "../../core/agent.js";
import { getLoop, listEngineNames } from "../../core/loops/index.js";
import { ContextService } from "../../core/context/index.js";
import { ToolService } from "../../core/tools/index.js";
import translation from "../../core/translation.js";
import { TurnError } from "../../core/turn-error.js";

function config() {
  return {
    readSettings: () => ({
      identity: "test identity",
      persona: "",
      instructions: "",
      model: "stub",
      provider: "stub",
      stream: false,
      translate: { enabled: false },
      skills: {},
    }),
    resolveTarget: () => ({ provider: "stub", model: "stub", baseUrl: null, apiKey: null }),
    resolveContextWindow: () => 128000,
  };
}

function harness(stream, translate) {
  const settings = config();
  if (translate) {
    const base = settings.readSettings();
    settings.readSettings = () => Object.assign({}, base, { translate });
  }
  const tools = new ToolService(new Map());
  const model = { stream };
  const context = new ContextService({ config: settings, model, tools, skills: null, store: null });
  const shared = {
    config: settings,
    model,
    context,
    tools,
    skills: null,
    interactions: null,
    store: null,
    subagents: null,
  };
  const gates = { activeSessions: new Set(), compacting: new Map(), bootId: "bare-test" };
  const agent = new Agent({ sessionId: null, persist: false, shared, gates });
  const core = {
    config: settings,
    model,
    context,
    tools,
    skills: null,
    interactions: null,
    subagents: null,
    workflow: null,
    jobs: null,
    terminals: null,
    lsp: null,
    team: null,
    schedule: null,
    a2a: null,
    store: null,
    goals: null,
    mcp: null,
    capabilities: null,
    agent,
  };
  return { core, agent };
}

test("bare runs one NodeGraph request without persistence or tool execution", async () => {
  const events = [];
  let requests = 0;
  const { core, agent } = harness(async () => {
    requests += 1;
    return { content: "hello", tool_calls: null, finish_reason: "stop" };
  });
  const result = await new NodeGraphEngine().runLoop(
    core,
    { mode: "bare", messages: [{ role: "user", content: "hi" }], stream: false, onEvent: (e) => events.push(e) },
    agent,
  );

  assert.equal(result.content, "hello");
  assert.equal(requests, 1);
  assert.equal(events.filter((e) => e.type === "done").length, 1);
  assert.equal(events.filter((e) => e.type === "turn-end").length, 1);
  assert.equal(events.filter((e) => e.type === "step-start").length, 0);
  assert.equal(events.filter((e) => e.type === "system-prompt").length, 0);
  assert.equal(events.filter((e) => e.type === "inbox").length, 0);
  assert.equal(agent.running(), false);
});

test("bare treats a stray tool_call as terminal and never executes it", async () => {
  const events = [];
  const { core, agent } = harness(async () => ({
    content: "",
    tool_calls: [{ id: "call_1", type: "function", function: { name: "no_such_tool", arguments: "{}" } }],
    finish_reason: "tool_calls",
  }));
  const result = await new NodeGraphEngine().runLoop(
    core,
    { mode: "bare", messages: [{ role: "user", content: "hi" }], stream: false, onEvent: (e) => events.push(e) },
    agent,
  );

  assert.equal(result.tool_calls.length, 1);
  assert.equal(events.filter((e) => e.type === "done").length, 1);
  assert.equal(events.filter((e) => e.type === "turn-end").length, 1);
  assert.equal(agent.running(), false);
});

test("AgentRuntime.chat({ mode: 'bare' }) routes through NodeGraph", async () => {
  const events = [];
  const settings = config();
  const tools = new ToolService(new Map());
  const model = {
    stream: async () => ({ content: "routed", tool_calls: null, finish_reason: "stop" }),
  };
  const context = new ContextService({ config: settings, model, tools, skills: null, store: null });
  const runtime = new AgentRuntime({
    config: settings,
    model,
    context,
    tools,
    skills: null,
    interactions: null,
    store: null,
  });
  const core = {
    config: settings,
    model,
    context,
    tools,
    skills: null,
    interactions: null,
    subagents: null,
    workflow: null,
    jobs: null,
    terminals: null,
    lsp: null,
    team: null,
    schedule: null,
    a2a: null,
    store: null,
    goals: null,
    mcp: null,
    capabilities: null,
    agent: runtime,
  };
  runtime.setCore(core);
  const result = await runtime.chat({
    mode: "bare",
    messages: [{ role: "user", content: "hi" }],
    stream: false,
    onEvent: (e) => events.push(e),
  });

  assert.equal(result.content, "routed");
  assert.equal(events.filter((e) => e.type === "done").length, 1);
  assert.equal(events.filter((e) => e.type === "turn-end").length, 1);
  assert.equal(events.filter((e) => e.type === "system-prompt").length, 0);
});

test("the removed linear name falls back to node-graph", async () => {
  assert.deepEqual(listEngineNames(), ["node-graph"]);
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const loop = await getLoop("linear");
    assert.equal(loop.name, "node-graph");
  } finally {
    console.warn = originalWarn;
  }
});

test("bare keeps input/output translation hooks on", async () => {
  const events = [];
  let seen = null;
  const original = translation.translateText;
  translation.translateText = async ({ text, target }) => (target === "en" ? "hello" : "你好。");
  try {
    const { core, agent } = harness(async (req) => {
      seen = req;
      return { content: "hello there.", tool_calls: null, finish_reason: "stop" };
    }, { enabled: true });
    const result = await new NodeGraphEngine().runLoop(
      core,
      { mode: "bare", messages: [{ role: "user", content: "你好" }], stream: false, onEvent: (e) => events.push(e) },
      agent,
    );
    assert.equal(result.content, "hello there.");
    const userMessages = seen.messages.filter((m) => m.role === "user");
    assert.equal(userMessages[userMessages.length - 1].content, "hello");
    const phases = events.filter((e) => e.type === "translation").map((e) => `${e.role}:${e.phase}`);
    assert.ok(phases.includes("user:start") && phases.includes("user:done"));
    assert.ok(phases.includes("assistant:start") && phases.includes("assistant:done"));
  } finally {
    translation.translateText = original;
  }
});

test("bare reports a model failure as a failed turn-end, never done", async () => {
  const events = [];
  const { core, agent } = harness(async () => {
    throw new TurnError("model-request-error", "provider down");
  });
  const result = await new NodeGraphEngine().runLoop(
    core,
    { mode: "bare", messages: [{ role: "user", content: "hi" }], stream: false, onEvent: (e) => events.push(e) },
    agent,
  );

  assert.equal(result.stopReason, "model-request-error");
  assert.equal(events.filter((e) => e.type === "done").length, 0);
  const end = events.find((e) => e.type === "turn-end");
  assert.equal(end.status, "failed");
  assert.equal(end.reason, "model-request-error");
  assert.equal(agent.running(), false);
});
