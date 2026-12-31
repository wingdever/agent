"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../../core/storage/store.js";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import defineRouterCommands from "../../../core/rpc/handlers/router.js";
import { RouterService } from "../../../core/router/index.js";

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
      bridgeHealth: async () => true,
      cancel: async (id) => ({ ok: true, aborted: true, id }),
      chatOpen: async (spec) => { dispatched.push(["chat_open", spec]); return { sessionId: "chat-9", workspace_id: spec.workspace_id, instance: spec.instance }; },
      chatPrompt: async (id, text) => { dispatched.push(["chat_prompt", id, text]); return { ok: true }; },
      chatClose: async (id) => { dispatched.push(["chat_close", id]); return { ok: true, closed: true }; },
    },
  };
  const workers = [
    { id: "codebuddy:1:1", type: "codebuddy", workspace_id: 1, instance: 1, workspace: "/ws/one", name: "CodeBuddy #1", description: "default", command: "codebuddy", args: ["--acp"], bridgeToken: "secret-token" },
    { id: "codebuddy:1:2", type: "codebuddy", workspace_id: 1, instance: 2, workspace: "/ws/two", name: "CodeBuddy #2", description: "alternate", command: "codebuddy", args: ["--acp"] },
  ];
  const service = {
    serviceEndpoint: () => "http://bridge.test",
    serviceToken: () => "service-token",
    listInstances: async () => workers,
    createInstance: async () => workers[0],
    health: async () => true,
  };
  core.routerService = new RouterService(core, {
    readRouter: () => ({ ...state }),
    writeRouter: (patch) => { state = { ...state, ...(patch || {}) }; return { ...state }; },
    service,
  });
  const rpc = new RpcRegistry(core);
  defineRouterCommands(rpc);
  return { dir, store, core, rpc, paused, dispatched, state: () => state };
}

test("router RPC keeps one area, gates the holder and reviews reports", async () => {
  const fx = await fixture();
  try {
    const initial = await fx.rpc.handle("router.state", {});
    assert.equal(initial.router_holder, "agent");
    assert.equal(initial.governance_session_id, 1);

    const bound = await fx.rpc.handle("router.bind_session", { session_id: 1 });
    assert.equal(bound.governance_session_id, 1);

    const held = await fx.rpc.handle("router.set_holder", { holder: "human" });
    assert.equal(held.router_holder, "human");
    assert.deepEqual(fx.paused, ["pause"]);

    const listed = await fx.rpc.handle("router.workers", {});
    assert.equal(listed.length, 2);
    assert.equal(listed[0].id, "codebuddy:1:1");
    assert.equal(listed[0].type, "codebuddy");
    assert.equal(listed[1].id, "codebuddy:1:2");
    assert.deepEqual([listed[1].workspace_id, listed[1].instance], [1, 2]);
    assert.equal(listed[0].bridge.online, true);
    assert.equal("bridgeToken" in listed[0], false, "bridge token stays in the main process");

    const started = await fx.rpc.handle("router.task_dispatch", {
      description: "probe task",
      prompt: "do work",
      cwd: { path: "/tmp/work", machine: "remote" },
      workspace_id: 1,
      instance: 2,
    });
    assert.equal(started.worker, "worker-1");
    assert.equal(fx.dispatched.length, 1);
    assert.equal(fx.dispatched[0].actor, "human");
    assert.equal(fx.dispatched[0].workspace_id, 1);
    assert.equal(fx.dispatched[0].instance, 2);
    assert.deepEqual(fx.dispatched[0].cwd, { path: "/tmp/work", machine: "remote" });
    assert.equal("pageId" in fx.dispatched[0], false);

    const continued = await fx.rpc.handle("router.task_continue", {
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

    const taskClosed = await fx.rpc.handle("router.task_close", { task_id: 1 });
    assert.equal(taskClosed.status, "ended");
    assert.deepEqual(fx.dispatched[2], ["close", 1]);

    await fx.store._insertRow("router_tasks", ["id", "title", "prompt", "status"], [1, "probe", "do work", "ended"]);
    await fx.store._insertRow("router_assignments", ["id", "task_id", "worker_id", "status"], [1, 1, "worker-1", "ended"]);
    await fx.store._insertRow("router_reports", ["id", "assignment_id", "status", "summary"], [1, 1, "ready", "done"]);

    const tasks = await fx.rpc.handle("router.tasks", {});
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].taskId, 1);
    assert.equal(tasks[0].reviewedAt, null);
    assert.equal(tasks[0].assignments.length, 1);
    assert.equal(tasks[0].assignments[0].assignmentId, 1);

    const review = await fx.rpc.handle("router.review", { report_id: 1, reviewed_by: "human" });
    assert.equal(review.reviewedBy, "human");
    const reviewed = await fx.rpc.handle("router.tasks", {});
    assert.equal(reviewed[0].reviewedBy, "human");
    assert.ok(reviewed[0].reviewedAt);

    await fx.rpc.handle("router.set_holder", { holder: "agent" });
    assert.deepEqual(fx.paused, ["pause", "resume"]);

    const events = [];
    let cancel = null;
    const stream = fx.rpc.handle("router.subscribe", {}, {
      onEvent: (event) => events.push(event),
      onCancel: (fn) => { cancel = fn; },
    });
    fx.core._listener({ type: "progress", assignmentId: 1, update: { kind: "text", text: "hi" } });
    fx.core._listener({ type: "report", assignmentId: 1, report: { status: "ready" } });
    assert.deepEqual(events.map((event) => event.type), ["progress", "report"]);
    cancel();
    await stream;

    const cancelled = await fx.rpc.handle("router.cancel", { assignment_id: 1 });
    assert.equal(cancelled.ok, true);

    const opened = await fx.rpc.handle("router.chat_open", { workspace_id: 1, instance: 1 });
    assert.equal(opened.sessionId, "chat-9");
    await fx.rpc.handle("router.chat_prompt", { session_id: "chat-9", text: "ping" });
    const closed = await fx.rpc.handle("router.chat_close", { session_id: "chat-9" });
    assert.equal(closed.closed, true);
    assert.deepEqual(fx.dispatched.slice(-3), [
      ["chat_open", { workspace_id: 1, instance: 1, cwd: undefined }],
      ["chat_prompt", "chat-9", "ping"],
      ["chat_close", "chat-9"],
    ]);
  } finally {
    await fx.store.close();
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});
