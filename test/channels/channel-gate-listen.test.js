"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { attach } from "../../core/loops/builtins/channel-listen/run.js";
import listenLib from "../../lib/channel-listen/index.js";

const { stopAllListeners } = listenLib;

function bindingsFile(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "channel-gate-bindings-"));
  const file = path.join(dir, "bindings.json");
  fs.writeFileSync(file, JSON.stringify(content));
  return file;
}

function fetchHarness() {
  const posts = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes("/proactive") && init && init.method === "POST") {
      const body = JSON.parse(init.body);
      posts.push(body);
      return { ok: true, status: 200, json: async () => ({ ok: true, acked: body.status === "ack" }) };
    }
    return {
      ok: true, status: 200,
      body: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(
            'data: {"type":"message","eventId":"g1","instanceId":"alice-qq","type":"qq","conversationKey":"G1","recvType":"group","mentioned":true,"messages":[{"role":"user","content":"这个怎么弄？"}]}\n\n'
          ));
          c.close();
        },
      }),
    };
  };
  return { posts, fetchImpl };
}

test("attach rejects a message via response gate: ACKs without opening a turn", async () => {
  stopAllListeners();
  const turns = [];
  const events = [];
  let gateCalls = 0;
  const { posts, fetchImpl } = fetchHarness();
  const core = { agent: { chat: async (ctx) => { turns.push(ctx); return { role: "assistant", content: "ok" }; } } };
  const listener = attach(core, {
    endpoint: "http://svc", instanceId: "alice-qq", fetchImpl, schedule: () => {}, log: () => {},
    bindingsFile: bindingsFile({ "alice-qq": { mode: "agent", agent: "qq-bot", response: { requireQuestion: true } } }),
    emit: (event) => events.push(event),
    evaluateGate: async ({ message, rule }) => {
      gateCalls += 1;
      assert.equal(message.instanceId, "alice-qq");
      assert.equal(rule.requireQuestion, true);
      return { respond: false, stage: "semantic", reason: "not-question", isQuestion: false, addressedToBot: true };
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(gateCalls, 1);
  assert.equal(turns.length, 0, "rejected message must not open a turn");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].status, "ack");
  assert.equal(posts[0].ackEventId, "g1");
  const gate = events.find((event) => event.type === "channel-gate");
  assert.equal(gate.phase, "reject");
  assert.equal(gate.reason, "not-question");
  listener.stop();
  stopAllListeners();
});

test("attach passes a message that clears the response gate into a turn", async () => {
  stopAllListeners();
  const turns = [];
  const events = [];
  const { posts, fetchImpl } = fetchHarness();
  const core = { agent: { chat: async (ctx) => { turns.push(ctx); return { role: "assistant", content: "ok" }; } } };
  const listener = attach(core, {
    endpoint: "http://svc", instanceId: "alice-qq", fetchImpl, schedule: () => {}, log: () => {},
    bindingsFile: bindingsFile({ "alice-qq": { mode: "agent", agent: "qq-bot", response: { requireQuestion: true } } }),
    emit: (event) => events.push(event),
    evaluateGate: async () => ({ respond: true, stage: "semantic", reason: "matched", isQuestion: true, addressedToBot: true }),
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(turns.length, 1);
  const gate = events.find((event) => event.type === "channel-gate");
  assert.equal(gate.phase, "pass");
  assert.equal(gate.isQuestion, true);
  // The turn itself finishes without sending, so the existing flow ACKs once
  // after the turn; there is no extra gate ACK.
  assert.equal(posts.length, 1);
  assert.equal(posts[0].status, "ack");
  assert.equal(posts[0].ackEventId, "g1");
  listener.stop();
  stopAllListeners();
});

test("attach skips the response gate when the instance has no response rule", async () => {
  stopAllListeners();
  const turns = [];
  let gateCalls = 0;
  const { fetchImpl } = fetchHarness();
  const core = { agent: { chat: async (ctx) => { turns.push(ctx); return { role: "assistant", content: "ok" }; } } };
  const listener = attach(core, {
    endpoint: "http://svc", instanceId: "alice-qq", fetchImpl, schedule: () => {}, log: () => {},
    bindingsFile: bindingsFile({ "alice-qq": { mode: "agent", agent: "qq-bot" } }),
    evaluateGate: async () => { gateCalls += 1; return { respond: false }; },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(gateCalls, 0);
  assert.equal(turns.length, 1);
  listener.stop();
  stopAllListeners();
});
