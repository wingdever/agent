"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import defineHostCommands from "../../../core/rpc/handlers/host.js";

function fakeCore({ cwd, sessionId = 1 } = {}) {
  const state = {
    workspaces: [{ id: 1, folder_path: cwd, folder_name: path.basename(cwd) }],
    sessions: [],
    approvals: [],
    events: [],
  };
  const agent = {
    interrupted: false,
    busy: false,
    inTurn() { return this.busy; },
    interrupt() { this.interrupted = true; return true; },
    async getOrCreate(id) {
      if (!state.sessions.some((row) => row.id === Number(id))) throw new Error("session not found: " + id);
      return this;
    },
  };
  const core = {
    store: {
      async run(op, params = {}) {
        switch (op) {
          case "workspace.list": return state.workspaces;
          case "workspace.get": return state.workspaces.find((row) => row.id === params.id) || null;
          case "workspace.create": {
            const row = { id: state.workspaces.length + 1, ...params };
            state.workspaces.push(row);
            return row;
          }
          case "session.list": return state.sessions;
          case "session.get": return state.sessions.find((row) => row.id === params.id) || null;
          case "session.create": {
            const row = { id: state.sessions.length + 1, ...params, updated_at: "2026-11-30 10:00:00" };
            state.sessions.push(row);
            return row;
          }
          case "session.profile.set": return { id: params.id };
          default: throw new Error("unknown store op: " + op);
        }
      },
    },
    agent: {
      async getOrCreate(id) {
        if (!state.sessions.some((row) => row.id === Number(id))) throw new Error("session not found: " + id);
        return agent;
      },
      get() { return agent; },
      agents() { return { dispose: () => true }; },
      async chat({ onEvent }) {
        onEvent({ type: "token", delta: "hello" });
        onEvent({ type: "turn-end", status: "succeeded" });
        return { role: "assistant", content: "hello" };
      },
    },
    interactions: {
      approve(id, decision) { state.approvals.push({ kind: "approval", id, decision }); return true; },
      answerQuestions(id, answers) { state.approvals.push({ kind: "question", id, answers }); return true; },
      answerPlanReview(id, payload) { state.approvals.push({ kind: "planReview", id, payload }); return true; },
      answerUserJob(id, payload) { state.approvals.push({ kind: "userJob", id, payload }); return true; },
    },
  };
  return { core, state, agent };
}

function makeRpc(core) {
  const rpc = new RpcRegistry(core);
  defineHostCommands(rpc);
  return rpc;
}

test("host session commands create, list, get and close a normal session", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "host-session-"));
  const { core } = fakeCore({ cwd });
  const rpc = makeRpc(core);
  try {
    const created = await rpc.handle("host.session.create", { cwd, title: "ACP test" });
    assert.equal(created.cwd, fs.realpathSync(cwd));
    assert.equal(created.title, "ACP test");
    assert.equal(String(created.sessionId), "1");

    const listed = await rpc.handle("host.session.list", { cwd });
    assert.equal(listed.sessions.length, 1);
    assert.equal(listed.sessions[0].sessionId, "1");

    const got = await rpc.handle("host.session.get", { sessionId: "1", cwd });
    assert.equal(got.sessionId, "1");

    const closed = await rpc.handle("host.session.close", { sessionId: "1" });
    assert.equal(closed.closed, true);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("host chat streams and rejects a busy session; cancel interrupts", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "host-chat-"));
  const { core } = fakeCore({ cwd });
  const rpc = makeRpc(core);
  try {
    const created = await rpc.handle("host.session.create", { cwd, title: "ACP chat" });
    const events = [];
    const result = await rpc.handle("host.chat", {
      sessionId: created.sessionId,
      text: "hi",
    }, { onEvent: (event) => events.push(event) });
    assert.deepEqual(result, { role: "assistant", content: "hello" });
    assert.equal(events[0].type, "token");
    assert.equal(events[0].delta, "hello");

    await assert.rejects(
      () => rpc.handle("host.chat", { sessionId: "999", text: "hi" }),
      /session not found/,
    );
    await assert.rejects(
      () => rpc.handle("host.chat", { sessionId: created.sessionId, text: " " }),
      /text is required/,
    );
    const cancelled = await rpc.handle("host.chat.cancel", { sessionId: created.sessionId });
    assert.equal(cancelled.cancelled, true);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("host interaction respond dispatches all interaction kinds", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "host-interaction-"));
  const { core, state } = fakeCore({ cwd });
  const rpc = makeRpc(core);
  try {
    assert.equal((await rpc.handle("host.interaction.respond", {
      id: 1, kind: "approval", decision: "approve",
    })).answered, true);
    assert.equal((await rpc.handle("host.interaction.respond", {
      id: 2, kind: "question", answers: [],
    })).answered, true);
    assert.equal((await rpc.handle("host.interaction.respond", {
      id: 3, kind: "planReview", payload: { approved: true },
    })).answered, true);
    assert.equal((await rpc.handle("host.interaction.respond", {
      id: 4, kind: "userJob", payload: { result: "ok" },
    })).answered, true);
    assert.deepEqual(state.approvals.map((entry) => entry.kind), ["approval", "question", "planReview", "userJob"]);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
