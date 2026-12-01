"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../../core/storage/store.js";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import definePageCommands from "../../../core/rpc/handlers/page.js";
import { PageService } from "../../../core/router/index.js";

async function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-rpc-test-"));
  const store = await createStore({ path: path.join(dir, "store.db") });
  await store._insertRow("workspaces", ["id", "folder_path", "folder_name"], [1, dir, "test"]);
  await store._insertRow("sessions", ["id", "workspace_id", "name"], [1, 1, "governance"]);
  const paused = [];
  const agent = {
    requestPause: () => { paused.push("pause"); return true; },
    resumeTurn: () => { paused.push("resume"); return true; },
    pause: { continueAt: null },
  };
  const dispatched = [];
  let state = { router_holder: "agent", governance_session_id: 1 };
  const core = {
    store,
    agent: { get: () => agent, resumeTurn: () => {} },
    router: {
      dispatch: async (spec) => {
        dispatched.push(spec);
        return { taskId: 1, assignmentId: 1, worker: "worker-1" };
      },
      continueTask: async (spec) => {
        dispatched.push(["continue", spec]);
        return { taskId: spec.taskId, assignmentId: 2, worker: "worker-1" };
      },
      closeTask: async (taskId) => {
        dispatched.push(["close", taskId]);
        return { taskId, status: "ended" };
      },
      subscribe: (listener) => { core._listener = listener; return () => { core._listener = null; }; },
      cancel: async (id) => ({ ok: true, aborted: true, id }),
      chatOpen: async (spec) => { dispatched.push(["chat_open", spec]); return { sessionId: "chat-9", workerId: spec.workerId }; },
      chatPrompt: async (id, text) => { dispatched.push(["chat_prompt", id, text]); return { ok: true }; },
      chatClose: async (id) => { dispatched.push(["chat_close", id]); return { ok: true, closed: true }; },
    },
  };
  const workers = [
    { id: "codebuddy/default", type: "codebuddy", instance: "default", name: "CodeBuddy", description: "default", command: "codebuddy", args: ["--acp"], bridgeToken: "secret-token" },
    { id: "codebuddy/review", type: "codebuddy", instance: "review", name: "Reviewer", description: "alternate", command: "codebuddy", args: ["--acp", "review"] },
  ];
  core.pages = new PageService(core, {
    readRouter: () => ({ ...state }),
    writeRouter: (patch) => { state = { ...state, ...(patch || {}) }; return { ...state }; },
    readWorkers: () => workers,
  });
  const rpc = new RpcRegistry(core);
  definePageCommands(rpc);
  return { dir, store, core, rpc, paused, dispatched, state: () => state };
}

test("page RPC keeps one area, gates the holder and reviews reports", async () => {
  const fx = await fixture();
  try {
    const initial = await fx.rpc.handle("page.state", {});
    assert.equal(initial.router_holder, "agent");
    assert.equal(initial.governance_session_id, 1);

    const bound = await fx.rpc.handle("page.bind_session", { session_id: 1 });
    assert.equal(bound.governance_session_id, 1);

    const held = await fx.rpc.handle("page.set_holder", { holder: "human" });
    assert.equal(held.router_holder, "human");
    assert.deepEqual(fx.paused, ["pause"]);

    const listed = await fx.rpc.handle("page.workers", {});
    assert.equal(listed.length, 2);
    assert.equal(listed[0].id, "codebuddy/default");
    assert.equal(listed[0].type, "codebuddy");
    assert.equal(listed[1].id, "codebuddy/review");
    assert.equal("bridgeToken" in listed[0], false, "bridge token stays in the main process");

    const started = await fx.rpc.handle("page.dispatch", {
      description: "probe task",
      prompt: "do work",
      cwd: { path: "/tmp/work", machine: "remote" },
      worker_id: "codebuddy/review",
    });
    assert.equal(started.worker, "worker-1");
    assert.equal(fx.dispatched.length, 1);
    assert.equal(fx.dispatched[0].actor, "human");
    assert.equal(fx.dispatched[0].workerId, "codebuddy/review");
    assert.deepEqual(fx.dispatched[0].cwd, { path: "/tmp/work", machine: "remote" });
    assert.equal("pageId" in fx.dispatched[0], false);

    const continued = await fx.rpc.handle("page.continue", {
      task_id: 1,
      prompt: "next step",
      description: "next",
    });
    assert.equal(continued.taskId, 1);
    assert.equal(continued.assignmentId, 2);
    assert.equal(fx.dispatched[1][0], "continue");
    assert.equal(fx.dispatched[1][1].taskId, 1);
    assert.equal(fx.dispatched[1][1].prompt, "next step");
    assert.equal(fx.dispatched[1][1].actor, "human");

    const taskClosed = await fx.rpc.handle("page.task_close", { task_id: 1 });
    assert.equal(taskClosed.status, "ended");
    assert.deepEqual(fx.dispatched[2], ["close", 1]);

    await fx.store._insertRow("router_tasks", ["id", "title", "prompt", "status"], [1, "probe", "do work", "ended"]);
    await fx.store._insertRow("router_assignments", ["id", "task_id", "worker_id", "status"], [1, 1, "worker-1", "ended"]);
    await fx.store._insertRow("router_reports", ["id", "assignment_id", "status", "summary"], [1, 1, "ready", "done"]);

    const tasks = await fx.rpc.handle("page.tasks", {});
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].taskId, 1);
    assert.equal(tasks[0].reviewedAt, null);
    assert.equal(tasks[0].assignments.length, 1);
    assert.equal(tasks[0].assignments[0].assignmentId, 1);

    const review = await fx.rpc.handle("page.review", { report_id: 1, reviewed_by: "human" });
    assert.equal(review.reviewedBy, "human");
    const reviewed = await fx.rpc.handle("page.tasks", {});
    assert.equal(reviewed[0].reviewedBy, "human");
    assert.ok(reviewed[0].reviewedAt);

    await fx.rpc.handle("page.set_holder", { holder: "agent" });
    assert.deepEqual(fx.paused, ["pause", "resume"]);

    const events = [];
    let cancel = null;
    const stream = fx.rpc.handle("page.subscribe", {}, {
      onEvent: (event) => events.push(event),
      onCancel: (fn) => { cancel = fn; },
    });
    fx.core._listener({ type: "progress", assignmentId: 1, update: { kind: "text", text: "hi" } });
    fx.core._listener({ type: "report", assignmentId: 1, report: { status: "ready" } });
    assert.deepEqual(events.map((event) => event.type), ["progress", "report"]);
    cancel();
    await stream;

    const cancelled = await fx.rpc.handle("page.cancel", { assignment_id: 1 });
    assert.equal(cancelled.ok, true);

    const opened = await fx.rpc.handle("page.chat_open", { worker_id: "codebuddy/default" });
    assert.equal(opened.sessionId, "chat-9");
    await fx.rpc.handle("page.chat_prompt", { session_id: "chat-9", text: "ping" });
    const closed = await fx.rpc.handle("page.chat_close", { session_id: "chat-9" });
    assert.equal(closed.closed, true);
    assert.deepEqual(fx.dispatched.slice(-3), [
      ["chat_open", { workerId: "codebuddy/default", cwd: undefined }],
      ["chat_prompt", "chat-9", "ping"],
      ["chat_close", "chat-9"],
    ]);
  } finally {
    await fx.store.close();
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});
