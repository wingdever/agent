"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";

import {
  normalizeResponseRule,
  hardGate,
  buildClassifierInput,
  parseVerdict,
  evaluateResponseGate,
  classifyMessage,
} from "../../core/channel-gate/index.js";

const PROVIDERS = [{
  name: "xf-yun",
  base_url: "https://maas.example/v2",
  api_key: "test-key",
  models: [{ name: "spark-x2.6-4b", enabled: true }],
}];

const MESSAGE = {
  eventId: "e1",
  instanceId: "alice-qq",
  conversationKey: "G1",
  recvType: "group",
  mentioned: true,
  messages: [{ role: "user", content: "这个报错怎么解决？" }],
};

function rule(overrides = {}) {
  return normalizeResponseRule({
    enabled: true,
    requireQuestion: true,
    requireAddressedToBot: true,
    botNames: ["alice"],
    semantic: { provider: "xf-yun", model: "spark-x2.6-4b", timeoutMs: 1000, onError: "deny" },
    ...overrides,
  });
}

function completion(content) {
  return JSON.stringify({
    choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
  });
}

function fakePost(content, calls = []) {
  return async (args) => {
    calls.push(args);
    const body = completion(content);
    return {
      stream: Readable.from([body]),
      cap: { provider: "test", model: args.payload.model, request: { headers: {}, body: args.payload }, response: { headers: {} } },
    };
  };
}

test("normalizeResponseRule applies defaults and rejects malformed rules", () => {
  const normalized = normalizeResponseRule({});
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.requireQuestion, true);
  assert.equal(normalized.requireAddressedToBot, true);
  assert.deepEqual(normalized.botNames, []);
  assert.equal(normalized.semantic.provider, "xf-yun");
  assert.equal(normalized.semantic.model, "spark-x2.6-4b");
  assert.equal(normalized.semantic.onError, "deny");
  assert.equal(normalizeResponseRule(null), null);

  assert.throws(() => normalizeResponseRule({ unknown: 1 }), /unknown/);
  assert.throws(() => normalizeResponseRule({ requireQuestion: "yes" }), /boolean/);
  assert.throws(() => normalizeResponseRule({ botNames: [""] }), /botNames/);
  assert.throws(() => normalizeResponseRule({ semantic: { onError: "ignore" } }), /onError/);
  assert.throws(() => normalizeResponseRule({ semantic: { timeoutMs: 0 } }), /timeoutMs/);
});

test("hardGate drops unmentioned group messages and lets private chats through", () => {
  const r = rule();
  assert.equal(hardGate({ recvType: "group", mentioned: false }, r).pass, false);
  assert.equal(hardGate({ recvType: "group", mentioned: true }, r).pass, true);
  assert.equal(hardGate({ recvType: "user" }, r).pass, true);
  assert.equal(hardGate({ recvType: "group", mentioned: false }, rule({ enabled: false })).pass, true);
  assert.equal(hardGate({ recvType: "group", mentioned: false }, rule({ requireAddressedToBot: false })).pass, true);
});

test("buildClassifierInput includes bot names and recent context without duplicating current message", () => {
  const input = buildClassifierInput({
    message: MESSAGE,
    contextMessages: [
      { role: "user", content: "大家好" },
      { role: "assistant", content: "你好" },
      { role: "user", content: "这个报错怎么解决？" },
    ],
    rule: rule(),
  });
  assert.match(input.system, /isQuestion/);
  assert.match(input.system, /alice/);
  assert.match(input.user, /群聊（已@机器人）/);
  assert.match(input.user, /成员: 大家好/);
  assert.match(input.user, /机器人: 你好/);
  assert.equal(input.user.includes("成员: 这个报错怎么解决？"), false, "current message is not repeated in context");
  assert.match(input.user, /最新消息: 这个报错怎么解决？/);
});

test("parseVerdict accepts fenced or wrapped JSON and rejects incomplete booleans", () => {
  assert.deepEqual(
    parseVerdict('```json\n{"isQuestion": true, "addressedToBot": false}\n```'),
    { isQuestion: true, addressedToBot: false }
  );
  assert.throws(() => parseVerdict("not json"), /not JSON/);
  assert.throws(() => parseVerdict('{"isQuestion": true}'), /addressedToBot/);
  assert.throws(() => parseVerdict(""), /empty/);
});

test("classifyMessage calls the configured cheap model and derives respond", async () => {
  const calls = [];
  const post = fakePost('{"isQuestion": true, "addressedToBot": true}', calls);
  const notify = () => {};
  const target = { rule: rule() };
  const result = await classifyMessage({
    message: MESSAGE, contextMessages: [], rule: target.rule, providers: PROVIDERS,
    post, track: notify, sessionId: "channel-gate:alice-qq",
  });
  assert.equal(result.respond, true);
  assert.equal(result.isQuestion, true);
  assert.equal(result.addressedToBot, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].baseUrl, "https://maas.example/v2");
  assert.equal(calls[0].apiKey, "test-key");
  assert.equal(calls[0].payload.model, "spark-x2.6-4b");
  assert.equal(calls[0].payload.reasoning_effort, "none");
  assert.equal(calls[0].payload.stream, false);
});

test("evaluateResponseGate rejects non-questions and messages not addressed to the bot", async () => {
  const nonQuestion = await evaluateResponseGate({
    instanceId: "alice-qq", message: MESSAGE, rule: rule(), providers: PROVIDERS,
    post: fakePost('{"isQuestion": false, "addressedToBot": true}'), track: () => {},
  });
  assert.equal(nonQuestion.respond, false);
  assert.equal(nonQuestion.reason, "not-question");
  assert.equal(nonQuestion.stage, "semantic");

  const notAddressed = await evaluateResponseGate({
    instanceId: "alice-qq", message: MESSAGE, rule: rule(), providers: PROVIDERS,
    post: fakePost('{"isQuestion": true, "addressedToBot": false}'), track: () => {},
  });
  assert.equal(notAddressed.respond, false);
  assert.equal(notAddressed.reason, "not-addressed-to-bot");
});

test("evaluateResponseGate hard gate skips the model call", async () => {
  let called = 0;
  const result = await evaluateResponseGate({
    instanceId: "alice-qq",
    message: { ...MESSAGE, mentioned: false },
    rule: rule(),
    providers: PROVIDERS,
    post: async () => { called += 1; throw new Error("must not call model"); },
    track: () => {},
  });
  assert.equal(result.respond, false);
  assert.equal(result.stage, "hard");
  assert.equal(result.reason, "not-mentioned");
  assert.equal(called, 0);
});

test("evaluateResponseGate applies onError fail-closed by default and fail-open when configured", async () => {
  const logs = [];
  const failing = async () => { throw new Error("HTTP 500"); };
  const denied = await evaluateResponseGate({
    instanceId: "alice-qq", message: MESSAGE, rule: rule(), providers: PROVIDERS,
    post: failing, track: () => {}, log: (line) => logs.push(line),
  });
  assert.equal(denied.respond, false);
  assert.equal(denied.stage, "semantic-error");
  assert.equal(denied.reason, "error-deny");
  assert.match(logs[0], /semantic gate failed/);

  const allowed = await evaluateResponseGate({
    instanceId: "alice-qq", message: MESSAGE,
    rule: rule({ semantic: { onError: "allow" } }),
    providers: PROVIDERS, post: failing, track: () => {},
  });
  assert.equal(allowed.respond, true);
  assert.equal(allowed.reason, "error-allow");
});

test("evaluateResponseGate rejects attachments with no text without calling the model", async () => {
  let called = 0;
  const result = await evaluateResponseGate({
    instanceId: "alice-qq",
    message: { ...MESSAGE, messages: [] },
    rule: rule(),
    providers: PROVIDERS,
    post: async () => { called += 1; },
    track: () => {},
  });
  assert.equal(result.respond, false);
  assert.equal(result.reason, "empty-text");
  assert.equal(called, 0);
});

test("evaluateResponseGate passes when semantic checks are disabled", async () => {
  let called = 0;
  const result = await evaluateResponseGate({
    instanceId: "alice-qq", message: MESSAGE,
    rule: rule({ requireQuestion: false, requireAddressedToBot: false }),
    providers: PROVIDERS,
    post: async () => { called += 1; },
    track: () => {},
  });
  assert.equal(result.respond, true);
  assert.equal(result.reason, "no-semantic-checks");
  assert.equal(called, 0);
});

test("evaluateResponseGate fails open on an invalid rule so a manual edit cannot silence a channel", async () => {
  const logs = [];
  const result = await evaluateResponseGate({
    instanceId: "alice-qq", message: MESSAGE, rule: { bogus: true },
    providers: PROVIDERS, log: (line) => logs.push(line),
  });
  assert.equal(result.respond, true);
  assert.equal(result.stage, "config-error");
  assert.match(logs[0], /invalid response rule/);
});
