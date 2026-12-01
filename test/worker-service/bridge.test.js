"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { startWorkerBridge } from "../../lib/worker-service/runtime.js";

function fakeDb() {
  const rows = [];
  let seq = 0;
  return {
    rows,
    run(sql, params = []) {
      if (/CREATE TABLE|ALTER TABLE/.test(sql)) return { changes: 0 };
      seq += 1;
      rows.push({
        seq,
        assignment_id: params[0],
        status: params[1],
        summary: params[2],
        acp_session_id: params[3],
        session_key: params[4],
        resumed: params[5],
        session_replaced: params[6],
        created_at: params[7],
      });
      return { lastInsertRowid: seq, changes: 1 };
    },
    all(sql, params = []) {
      if (/PRAGMA table_info/.test(sql)) {
        return [
          { name: "acp_session_id" },
          { name: "session_key" },
          { name: "resumed" },
          { name: "session_replaced" },
        ];
      }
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

function fakeWorkerSessions(respond, { resume = false } = {}) {
  const opened = [];
  const openWorkerSession = async ({ worker, cwd, resumeSessionId = null }) => {
    const record = {
      id: resumeSessionId && resume ? resumeSessionId : `acp-${opened.length + 1}`,
      cwd,
      prompts: [],
      worker,
      resumeSessionId,
    };
    opened.push(record);
    return {
      sessionId: record.id,
      cwd,
      resumed: Boolean(resumeSessionId && resume),
      prompt: async (text) => {
        record.prompts.push(text);
        return respond({ record, text, cwd });
      },
      cancel: async () => {},
      close: async () => { record.closed = true; },
    };
  };
  return { opened, openWorkerSession };
}

function bridgeDeps(db, openWorkerSession, openChatSession = null) {
  return {
    acquireLock: () => ({ ok: true, file: "/tmp/worker-bridge-test.lock", pid: 1 }),
    releaseLock: () => {},
    ensureToken: () => "bridge-token",
    createSqlite: async () => db,
    openWorkerSession,
    ...(openChatSession ? { openChatSession } : {}),
  };
}

const headers = { Authorization: "Bearer bridge-token", "Content-Type": "application/json" };

test("worker bridge marks a missing resumed session and can close it", async () => {
  const db = fakeDb();
  const sessions = fakeWorkerSessions(({ record, text }) => ({
    stopReason: "end_turn",
    acpSessionId: record.id,
    finalText: `turn: ${text}`,
  }), { resume: false });
  const bridge = await startWorkerBridge({
    instanceId: "codebuddy/resume",
    worker: { id: "codebuddy/resume", command: "codebuddy", args: [] },
    token: "bridge-token",
    deps: bridgeDeps(db, sessions.openWorkerSession),
  });
  try {
    await fetch(`${bridge.url}/assignments`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        assignmentId: "a-resume",
        prompt: "continue after restart",
        cwd: { path: "work", machine: "remote" },
        sessionKey: "task:t-2",
        resumeSessionId: "acp-old",
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(sessions.opened[0].resumeSessionId, "acp-old");
    assert.equal(sessions.opened[0].id, "acp-1", "the fake agent did not resume the old id");
    assert.equal(db.rows[0].resumed, 0);
    assert.equal(db.rows[0].session_replaced, 1);

    const closed = await fetch(`${bridge.url}/task-sessions/${encodeURIComponent("task:t-2")}`, {
      method: "DELETE",
      headers,
    });
    assert.equal(closed.status, 200);
    assert.equal((await closed.json()).closed, true);
    assert.equal((await (await fetch(`${bridge.url}/health`)).json()).sessions, 0);
  } finally {
    await bridge.stop();
  }
});

test("worker bridge returns the ACP final output as the report", async () => {
  const db = fakeDb();
  const worker = { id: "codebuddy/test", command: "codebuddy", args: ["--acp"], endpoint: "http://unused" };
  const sessions = fakeWorkerSessions(({ record, text, cwd }) => ({
    stopReason: "end_turn",
    acpSessionId: record.id,
    finalText: `bridge ok: ${text} @ ${cwd}`,
  }));
  const bridge = await startWorkerBridge({
    instanceId: "codebuddy/test",
    worker,
    port: 0,
    token: "bridge-token",
    deps: bridgeDeps(db, sessions.openWorkerSession),
  });

  try {
    const unauth = await fetch(`${bridge.url}/health`, { headers: { Authorization: "Bearer wrong" } });
    assert.equal(unauth.status, 200, "health is public like the channel service");

    const denied = await fetch(`${bridge.url}/assignments`, { method: "POST", body: "{}" });
    assert.equal(denied.status, 401);

    const health = await (await fetch(`${bridge.url}/health`)).json();
    assert.equal(health.workerId, worker.id);
    assert.deepEqual(health.features, ["assignments", "reports", "chat", "sessions"]);

    const posted = await fetch(`${bridge.url}/assignments`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        assignmentId: "assignment-1",
        prompt: "do work",
        cwd: { path: "relative-work", machine: "remote" },
      }),
    });
    assert.equal(posted.status, 202);
    assert.equal((await posted.json()).accepted, true);
    assert.equal(sessions.opened.length, 1);
    assert.equal(sessions.opened[0].cwd, path.resolve("relative-work"));
    assert.deepEqual(sessions.opened[0].prompts, ["do work"], "the bridge must not inject router instructions into the worker prompt");

    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(db.rows.length, 1);
    assert.equal(db.rows[0].status, "ready");
    assert.match(db.rows[0].summary, /bridge ok: do work/);
    assert.equal(db.rows[0].acp_session_id, "acp-1");
    assert.equal(db.rows[0].session_key, "assignment:assignment-1");
    assert.equal(db.rows[0].resumed, 0);
    assert.equal(db.rows[0].session_replaced, 0);
    assert.equal(sessions.opened[0].closed, true, "an assignment without sessionKey stays one-shot");

    const stream = await fetch(`${bridge.url}/assignments/subscribe?since=0`, {
      headers: { Authorization: "Bearer bridge-token" },
    });
    const frames = await readFrames(stream, 2);
    assert.equal(frames[0].type, "snapshot");
    assert.equal(frames[1].type, "report");
    assert.equal(frames[1].assignmentId, "assignment-1");
    assert.equal(frames[1].report.acpSessionId, "acp-1");
    assert.equal(frames[1].report.sessionKey, "assignment:assignment-1");
    assert.equal(frames[1].report.createdAt.length > 10, true);
  } finally {
    await bridge.stop();
  }
});

test("worker bridge closes an unhealthy session instead of reusing it", async () => {
  const db = fakeDb();
  let closed = false;
  let healthy = true;
  const openWorkerSession = async () => ({
    sessionId: "acp-bad",
    cwd: process.cwd(),
    resumed: false,
    prompt: async () => {
      healthy = false;
      throw new Error("prompt transport failure");
    },
    cancel: async () => {},
    close: async () => { closed = true; },
    isHealthy: () => healthy,
  });
  const bridge = await startWorkerBridge({
    instanceId: "codebuddy/unhealthy",
    worker: { id: "codebuddy/unhealthy", command: "codebuddy", args: [] },
    token: "bridge-token",
    deps: bridgeDeps(db, openWorkerSession),
  });
  try {
    await fetch(`${bridge.url}/assignments`, {
      method: "POST",
      headers,
      body: JSON.stringify({ assignmentId: "a-bad", prompt: "do work", sessionKey: "task:bad" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(closed, true);
    assert.equal(db.rows[0].status, "failed");
    assert.equal((await (await fetch(`${bridge.url}/health`)).json()).sessions, 0);
  } finally {
    await bridge.stop();
  }
});

test("worker bridge keeps a session for the same sessionKey", async () => {
  const db = fakeDb();
  const sessions = fakeWorkerSessions(({ record, text }) => ({
    stopReason: "end_turn",
    acpSessionId: record.id,
    finalText: `turn: ${text}`,
  }));
  const bridge = await startWorkerBridge({
    instanceId: "codebuddy/continue",
    worker: { id: "codebuddy/continue", command: "codebuddy", args: [] },
    token: "bridge-token",
    deps: bridgeDeps(db, sessions.openWorkerSession),
  });

  try {
    for (const [assignmentId, prompt] of [["a-1", "first"], ["a-2", "second"]]) {
      const posted = await fetch(`${bridge.url}/assignments`, {
        method: "POST",
        headers,
        body: JSON.stringify({ assignmentId, prompt, cwd: { path: "work", machine: "remote" }, sessionKey: "task:t-1" }),
      });
      assert.equal(posted.status, 202);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sessions.opened.length, 1, "both Assignments must reuse one ACP session");
    assert.deepEqual(sessions.opened[0].prompts, ["first", "second"]);
    assert.equal(sessions.opened[0].closed, undefined, "a Task session stays live after a Report");
    assert.equal(db.rows.length, 2);
    assert.deepEqual(db.rows.map((row) => row.summary), ["turn: first", "turn: second"]);
    assert.equal(db.rows[1].acp_session_id, "acp-1");
    assert.equal(db.rows[1].session_key, "task:t-1");
    assert.equal(db.rows[1].resumed, 1);
    assert.equal(db.rows[1].session_replaced, 0);

    const health = await (await fetch(`${bridge.url}/health`)).json();
    assert.equal(health.sessions, 1);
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
    deps: bridgeDeps(db, fakeWorkerSessions(() => ({})).openWorkerSession, async ({ onUpdate }) => {
      onUpdate({ kind: "text", text: "hello" });
      return {
        sessionId: "chat-1",
        prompt: async (text) => { prompts.push(text); onUpdate({ kind: "text", text: "pong" }); return { stopReason: "end_turn" }; },
        close: async () => {},
      };
    }),
  });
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

test("worker bridge reports an empty final output as blocked", async () => {
  const db = fakeDb();
  const sessions = fakeWorkerSessions(({ record }) => ({
    stopReason: "end_turn",
    acpSessionId: record.id,
    finalText: "",
  }));
  const bridge = await startWorkerBridge({
    instanceId: "codebuddy/fallback",
    worker: { id: "codebuddy/fallback", command: "codebuddy", args: [] },
    token: "bridge-token",
    deps: bridgeDeps(db, sessions.openWorkerSession),
  });
  try {
    await fetch(`${bridge.url}/assignments`, {
      method: "POST",
      headers,
      body: JSON.stringify({ assignmentId: "assignment-2", prompt: "do work" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(db.rows.length, 1);
    assert.equal(db.rows[0].status, "blocked");
    assert.match(db.rows[0].summary, /without producing a final output/);
  } finally {
    await bridge.stop();
  }
});
