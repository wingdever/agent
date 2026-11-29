"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { startWorkerBridge } from "../../lib/worker-service/runtime.js";

function fakeDb() {
  const rows = [];
  let seq = 0;
  return {
    rows,
    run(sql, params = []) {
      if (/CREATE TABLE/.test(sql)) return { changes: 0 };
      seq += 1;
      rows.push({ seq, assignment_id: params[0], status: params[1], summary: params[2], created_at: params[3] });
      return { lastInsertRowid: seq, changes: 1 };
    },
    all(sql, params = []) {
      const since = Number(params[0] || 0);
      return rows.filter((row) => row.seq > since);
    },
    close() {},
  };
}

async function readFrames(response, count, timeoutMs = 3000) {
  const frames = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const timer = setTimeout(() => reader.cancel(), timeoutMs);
  try {
    let buffer = "";
    while (frames.length < count) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while (frames.length < count && (index = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const line = block.split("\n").find((entry) => entry.startsWith("data:"));
        if (line) frames.push(JSON.parse(line.slice(5).trim()));
      }
    }
  } finally {
    clearTimeout(timer);
    try { await reader.cancel(); } catch (_) {}
  }
  return frames;
}

test("worker bridge accepts an assignment, records the report and replays it over SSE", async () => {
  const db = fakeDb();
  let reportHandler = null;
  const worker = { id: "codebuddy/test", command: "codebuddy", args: ["--acp"], endpoint: "http://unused" };
  const bridge = await startWorkerBridge({
    instanceId: "codebuddy/test",
    worker,
    port: 0,
    token: "bridge-token",
    deps: {
      acquireLock: () => ({ ok: true, file: "/tmp/worker-bridge-test.lock", pid: 1 }),
      releaseLock: () => {},
      ensureToken: () => "bridge-token",
      createSqlite: async () => db,
      createReportServer: async ({ onReport }) => {
        reportHandler = onReport;
        return {
          url: "http://127.0.0.1:1/mcp",
          register() {},
          revoke() {},
          close: async () => {},
        };
      },
      runWorker: async ({ prompt }) => {
        assert.match(prompt, /worker completing one router assignment/);
        await reportHandler("assignment-1", { status: "ready", summary: "bridge ok" });
        return { stopReason: "end_turn" };
      },
    },
  });

  try {
    const unauth = await fetch(`${bridge.url}/health`, { headers: { Authorization: "Bearer wrong" } });
    assert.equal(unauth.status, 200, "health is public like the channel service");

    const denied = await fetch(`${bridge.url}/assignments`, { method: "POST", body: "{}" });
    assert.equal(denied.status, 401);

    const health = await (await fetch(`${bridge.url}/health`)).json();
    assert.equal(health.workerId, worker.id);
    assert.deepEqual(health.features, ["assignments", "reports", "chat"]);

    const posted = await fetch(`${bridge.url}/assignments`, {
      method: "POST",
      headers: { Authorization: "Bearer bridge-token", "Content-Type": "application/json" },
      body: JSON.stringify({ assignmentId: "assignment-1", prompt: "do work", cwd: "/tmp" }),
    });
    assert.equal(posted.status, 202);
    assert.equal((await posted.json()).accepted, true);

    // The worker's report is stored before the assignment response resolves.
    assert.equal(db.rows.length, 1);
    assert.equal(db.rows[0].status, "ready");

    const stream = await fetch(`${bridge.url}/assignments/subscribe?since=0`, {
      headers: { Authorization: "Bearer bridge-token" },
    });
    const frames = await readFrames(stream, 2);
    assert.equal(frames[0].type, "snapshot");
    assert.equal(frames[1].type, "report");
    assert.equal(frames[1].assignmentId, "assignment-1");
    assert.equal(frames[1].report.summary, "bridge ok");
  } finally {
    await bridge.stop();
  }
});

test("worker bridge publishes progress frames from ACP updates", async () => {
  const db = fakeDb();
  let reportHandler = null;
  const bridge = await startWorkerBridge({
    instanceId: "codebuddy/progress",
    worker: { id: "codebuddy/progress", command: "codebuddy", args: [] },
    token: "bridge-token",
    deps: {
      acquireLock: () => ({ ok: true, file: "/tmp/worker-bridge-progress.lock", pid: 1 }),
      releaseLock: () => {},
      ensureToken: () => "bridge-token",
      createSqlite: async () => db,
      createReportServer: async ({ onReport }) => {
        reportHandler = onReport;
        return { url: "http://127.0.0.1:1/mcp", register() {}, revoke() {}, close: async () => {} };
      },
      runWorker: async ({ onUpdate }) => {
        onUpdate({ kind: "tool_call", toolCallId: "c1", name: "read", status: "completed" });
        await reportHandler("assignment-3", { status: "ready", summary: "done" });
        return { stopReason: "end_turn" };
      },
    },
  });
  try {
    const stream = await fetch(`${bridge.url}/assignments/subscribe?since=0`, {
      headers: { Authorization: "Bearer bridge-token" },
    });
    await fetch(`${bridge.url}/assignments`, {
      method: "POST",
      headers: { Authorization: "Bearer bridge-token", "Content-Type": "application/json" },
      body: JSON.stringify({ assignmentId: "assignment-3", prompt: "do work" }),
    });
    const frames = await readFrames(stream, 3);
    assert.equal(frames[0].type, "snapshot");
    assert.equal(frames[1].type, "progress");
    assert.equal(frames[1].update.name, "read");
    assert.equal(frames[2].type, "report");
  } finally {
    await bridge.stop();
  }
});

test("worker bridge keeps a chat session and streams chat frames", async () => {
  const db = fakeDb();
  const prompts = [];
  const bridge = await startWorkerBridge({
    instanceId: "codebuddy/chat",
    worker: { id: "codebuddy/chat", command: "codebuddy", args: [] },
    token: "bridge-token",
    deps: {
      acquireLock: () => ({ ok: true, file: "/tmp/worker-bridge-chat.lock", pid: 1 }),
      releaseLock: () => {},
      ensureToken: () => "bridge-token",
      createSqlite: async () => db,
      createReportServer: async () => ({ url: "http://127.0.0.1:1/mcp", register() {}, revoke() {}, close: async () => {} }),
      runWorker: async () => ({ stopReason: "end_turn" }),
      openChatSession: async ({ onUpdate }) => {
        onUpdate({ kind: "text", text: "hello" });
        return {
          sessionId: "chat-1",
          prompt: async (text) => { prompts.push(text); onUpdate({ kind: "text", text: "pong" }); return { stopReason: "end_turn" }; },
          close: async () => {},
        };
      },
    },
  });
  const headers = { Authorization: "Bearer bridge-token", "Content-Type": "application/json" };
  try {
    const stream = await fetch(`${bridge.url}/assignments/subscribe?since=0`, { headers });
    const opened = await fetch(`${bridge.url}/sessions`, { method: "POST", headers, body: "{}" });
    assert.equal(opened.status, 201);
    const sessionId = (await opened.json()).sessionId;
    assert.ok(sessionId);

    const sent = await fetch(`${bridge.url}/sessions/${sessionId}/prompt`, {
      method: "POST", headers, body: JSON.stringify({ text: "ping" }),
    });
    assert.equal(sent.status, 200);
    assert.deepEqual(prompts, ["ping"]);

    const frames = await readFrames(stream, 4);
    assert.deepEqual(frames.map((frame) => frame.type), ["snapshot", "chat", "chat", "chat_end"]);
    assert.equal(frames[1].update.text, "hello");
    assert.equal(frames[2].update.text, "pong");
    assert.equal(frames[3].stopReason, "end_turn");

    const closed = await fetch(`${bridge.url}/sessions/${sessionId}`, { method: "DELETE", headers });
    assert.equal(closed.status, 200);
    const health = await (await fetch(`${bridge.url}/health`)).json();
    assert.equal(health.chatSessions, 0);
  } finally {
    await bridge.stop();
  }
});

test("worker bridge generates a fallback report when the worker never reports", async () => {
  const db = fakeDb();
  const bridge = await startWorkerBridge({
    instanceId: "codebuddy/fallback",
    worker: { id: "codebuddy/fallback", command: "codebuddy", args: [] },
    token: "bridge-token",
    deps: {
      acquireLock: () => ({ ok: true, file: "/tmp/worker-bridge-fallback.lock", pid: 1 }),
      releaseLock: () => {},
      ensureToken: () => "bridge-token",
      createSqlite: async () => db,
      createReportServer: async () => ({ url: "http://127.0.0.1:1/mcp", register() {}, revoke() {}, close: async () => {} }),
      runWorker: async () => ({ stopReason: "end_turn" }),
    },
  });
  try {
    await fetch(`${bridge.url}/assignments`, {
      method: "POST",
      headers: { Authorization: "Bearer bridge-token", "Content-Type": "application/json" },
      body: JSON.stringify({ assignmentId: "assignment-2", prompt: "do work" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(db.rows.length, 1);
    assert.equal(db.rows[0].status, "blocked");
    assert.match(db.rows[0].summary, /without calling router_report/);
  } finally {
    await bridge.stop();
  }
});
