"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../../core/storage/store.js";
import { RouterService, RouterRuntime } from "../../../core/router/index.js";
import { createBridgeManager } from "../../../core/router/bridge-manager.js";
import { loadTools } from "../../../core/tools/registry.js";
import { createToolGrants } from "../../../core/policy/index.js";
import routerDispatchTool from "../../../tools/router/dispatch/run.js";
import routerContinueTool from "../../../tools/router/continue/run.js";
import routerCloseTool from "../../../tools/router/close/run.js";

async function fixture(holder = "agent") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-runtime-test-"));
  const store = await createStore({ path: path.join(dir, "store.db") });
  await store._insertRow("workspaces", ["id", "folder_path", "folder_name"], [1, dir, "test"]);
  await store._insertRow("sessions", ["id", "workspace_id", "name"], [1, 1, "governance"]);
  let state = { router_holder: holder, governance_session_id: 1 };
  const workers = [{
    id: "codebuddy:1:1", type: "codebuddy", workspace_id: 1, instance: 1, workspace: dir, name: "CodeBuddy #1",
    description: "test worker", command: "codebuddy", args: ["--acp"], endpoint: "http://bridge.test",
  }];
  const core = { store, agent: { get: () => null } };
  core.routerService = new RouterService(core, {
    readRouter: () => ({ ...state }),
    writeRouter: (patch) => { state = { ...state, ...(patch || {}) }; return { ...state }; },
    readWorkers: () => workers,
  });
  return { dir, store, core, workers };
}

// A bridge that delivers the report chosen by `reportFor(assignmentId)` as an
// SSE frame during postAssignment, mirroring a worker that reports on its turn.
function bridgeFactory(reportFor, posted) {
  return ({ endpoint }) => {
    let onFrame = null;
    const client = {
      endpoint,
      postAssignment: async ({ assignmentId, prompt, cwd, sessionKey, resumeSessionId }) => {
        posted.push({ assignmentId, prompt, cwd, sessionKey, resumeSessionId });
        const report = reportFor && reportFor(assignmentId);
        if (report && onFrame) {
          await onFrame({ type: "report", assignmentId, seq: 1, report });
        }
        return { ok: true, accepted: true, assignmentId };
      },
      subscribe: async ({ signal, onFrame: cb }) => {
        onFrame = cb;
        if (signal.aborted) return;
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      },
      cancel: async () => {},
      health: async () => ({}),
      openSession: async () => ({ ok: true, sessionId: "chat-42", cwd: "/tmp" }),
      promptSession: async (id, text) => { posted.push(["prompt", id, text]); return { ok: true, stopReason: "end_turn" }; },
      closeSession: async (id) => { posted.push(["close", id]); return { ok: true, closed: true }; },
      closeTaskSession: async (key) => { posted.push(["close_task", key]); return { ok: true, closed: true }; },
    };
    return client;
  };
}

function makeRuntime(core, createBridgeClient, overrides = {}) {
  return new RouterRuntime(core, {
    createBridgeClient,
    ...(overrides.bridgeManager ? { bridgeManager: overrides.bridgeManager } : {}),
    resumeParent: overrides.resumeParent || (async () => ({ content: "" })),
    logger: { warn: () => {}, info: () => {} },
  });
}

test("router tools are registered with a router.dispatch grant", async () => {
  const tools = await loadTools();
  for (const name of ["router_dispatch", "router_continue", "router_close"]) {
    const tool = tools.get(name);
    assert.ok(tool, `${name} is registered`);
    assert.equal(tool.group, "agent");
    assert.equal(tool.mode, "both");
    assert.deepEqual(tool.requires, ["router.dispatch"]);
  }

  const grants = createToolGrants({
    requires: ["router.dispatch"],
    runtime: {
      routerDispatch: async () => ({ worker: "worker-1" }),
      routerContinue: async ({ taskId }) => ({ taskId, worker: "worker-1" }),
      routerClose: async (taskId) => ({ taskId, status: "ended" }),
    },
  });
  assert.equal(
    await routerDispatchTool.run({ description: "probe", prompt: "do work" }, { capabilities: grants }),
    "started worker-1",
  );
  assert.equal(
    await routerContinueTool.run({ task_id: 1, prompt: "next" }, { capabilities: grants }),
    "continued worker-1",
  );
  assert.equal(
    await routerCloseTool.run({ task_id: 1 }, { capabilities: grants }),
    "closed task 1",
  );
});

test("dispatch posts to the bridge and settles the report from SSE", async () => {
  const { dir, store, core } = await fixture();
  const delivered = [];
  const events = [];
  const posted = [];
  const runtime = makeRuntime(core, bridgeFactory(() => ({ status: "ready", summary: "work finished" }), posted), {
    resumeParent: async (_core, ctx) => { delivered.push(ctx); return { content: "" }; },
  });
  try {
    const started = await runtime.dispatch({
      actor: "agent",
      description: "probe task",
      prompt: "finish the work",
      defaultCwd: dir,
      onEvent: (event) => events.push(event),
    });
    assert.equal(started.worker, "codebuddy:1:1-1");
    await runtime.drain();

    const task = await store.db.prepare("SELECT * FROM router_tasks WHERE id=1").get();
    const assignment = await store.db.prepare("SELECT * FROM router_assignments WHERE id=1").get();
    const report = await store.db.prepare("SELECT * FROM router_reports WHERE assignment_id=1").get();
    assert.equal(task.status, "open", "a Report ends the Assignment, not the Task");
    assert.equal(assignment.status, "ended");
    assert.equal(report.status, "ready");
    assert.equal(report.summary, "work finished");
    assert.equal(posted.length, 1);
    assert.equal(posted[0].assignmentId, 1);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].sessionId, 1);
    assert.equal(delivered[0].inputSource, "router-report");
    assert.match(delivered[0].messages[0].content, /status ready/);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "page:report");
  } finally {
    await runtime.dispose();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("router_continue appends an Assignment to the same Task session", async () => {
  const { dir, store, core } = await fixture();
  const delivered = [];
  const posted = [];
  const runtime = makeRuntime(core, bridgeFactory(
    (assignmentId) => ({ status: "ready", summary: `report ${assignmentId}`, acpSessionId: `acp-${assignmentId}` }),
    posted,
  ), { resumeParent: async (_core, ctx) => { delivered.push(ctx); return { content: "" }; } });
  try {
    const first = await runtime.dispatch({
      actor: "agent",
      prompt: "step one",
      cwd: { path: dir, machine: "host" },
      defaultCwd: dir,
    });
    await runtime.drain();
    const second = await runtime.continueTask({ actor: "agent", taskId: first.taskId, prompt: "step two" });
    await runtime.drain();

    assert.equal(first.taskId, second.taskId);
    assert.notEqual(first.assignmentId, second.assignmentId);
    assert.equal(posted.length, 2);
    assert.deepEqual(posted.map((entry) => entry.sessionKey), ["task:1", "task:1"]);
    assert.deepEqual(posted.map((entry) => entry.resumeSessionId), [null, "acp-1"]);
    assert.deepEqual(posted.map((entry) => entry.assignmentId), [1, 2]);
    assert.equal(posted[1].cwd.path, dir, "continuation reuses the Task cwd");
    assert.equal(posted[1].cwd.machine, "host");

    const task = await store.db.prepare("SELECT * FROM router_tasks WHERE id=1").get();
    const assignments = await store.db.prepare("SELECT * FROM router_assignments WHERE task_id=1 ORDER BY id").all();
    assert.equal(task.status, "open");
    assert.equal(assignments.length, 2);
    assert.equal(assignments[1].acp_session_id, "acp-2");
    assert.equal(delivered.length, 2);
    assert.match(delivered[1].messages[0].content, /router_continue/);
    assert.match(delivered[1].messages[0].content, /task_id=1/);

    await runtime.closeTask(first.taskId);
    assert.deepEqual(posted[2], ["close_task", "task:1"]);
    await assert.rejects(
      runtime.continueTask({ actor: "agent", taskId: first.taskId, prompt: "step three" }),
      /task is closed/,
    );
  } finally {
    await runtime.dispose();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a blocked report from the bridge settles as blocked", async () => {
  const { dir, store, core } = await fixture();
  const runtime = makeRuntime(core, bridgeFactory(
    () => ({ status: "blocked", summary: "worker ended without producing a final output" }),
    [],
  ));
  try {
    await runtime.dispatch({ actor: "agent", prompt: "do work", defaultCwd: dir });
    await runtime.drain();
    const report = await store.db.prepare("SELECT * FROM router_reports WHERE assignment_id=1").get();
    assert.equal(report.status, "blocked");
    assert.match(report.summary, /without producing a final output/);
  } finally {
    await runtime.dispose();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("chat sessions are independent of the holder and of task delegation", async () => {
  const { dir, core } = await fixture("human");
  const posted = [];
  const runtime = makeRuntime(core, bridgeFactory(null, posted));
  try {
    const opened = await runtime.chatOpen({
      workspace_id: 1,
      instance: 1,
      cwd: { path: dir, machine: "host" },
    });
    assert.equal(opened.sessionId, "chat-42");
    await runtime.chatPrompt("chat-42", "hello");
    assert.deepEqual(posted[0], ["prompt", "chat-42", "hello"]);
    const closed = await runtime.chatClose("chat-42");
    assert.equal(closed.closed, true);
    assert.equal(runtime._chatSessions.size, 0);
  } finally {
    await runtime.dispose();
  }
});

test("human holder gates agent dispatch and keeps reports in the area", async () => {
  const { dir, store, core } = await fixture("human");
  const delivered = [];
  const runtime = makeRuntime(core, bridgeFactory(
    () => ({ status: "ready", summary: "human-visible" }),
    [],
  ), { resumeParent: async (_core, ctx) => { delivered.push(ctx); return { content: "" }; } });
  try {
    await assert.rejects(
      runtime.dispatch({ actor: "agent", prompt: "do work", defaultCwd: dir }),
      /human holds the router role/,
    );
    await runtime.dispatch({ actor: "human", prompt: "do work", defaultCwd: dir });
    await runtime.drain();
    const report = await store.db.prepare("SELECT * FROM router_reports WHERE assignment_id=1").get();
    assert.equal(report.status, "ready");
    assert.equal(report.summary, "human-visible");
    assert.equal(delivered.length, 0, "a paused governance session receives no report");
  } finally {
    await runtime.dispose();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("duplicate report frames settle the assignment once", async () => {
  const { dir, store, core } = await fixture();
  const delivered = [];
  const posted = [];
  const createBridgeClient = ({ endpoint }) => {
    let onFrame = null;
    return {
      endpoint,
      postAssignment: async ({ assignmentId }) => {
        posted.push(assignmentId);
        const frame = { type: "report", assignmentId, seq: 1, report: { status: "ready", summary: "once" } };
        if (onFrame) {
          await onFrame(frame);
          await onFrame({ ...frame, seq: 2, report: { status: "failed", summary: "duplicate" } });
        }
        return { ok: true, accepted: true, assignmentId };
      },
      subscribe: async ({ signal, onFrame: cb }) => {
        onFrame = cb;
        if (signal.aborted) return;
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      },
      cancel: async () => {},
      health: async () => ({}),
      openSession: async () => ({ ok: true, sessionId: "chat-42", cwd: dir }),
      promptSession: async () => ({ ok: true, stopReason: "end_turn" }),
      closeSession: async () => ({ ok: true, closed: true }),
    };
  };
  const runtime = makeRuntime(core, createBridgeClient, {
    resumeParent: async (_core, ctx) => { delivered.push(ctx); return { content: "" }; },
  });
  try {
    await runtime.dispatch({ actor: "agent", prompt: "do work", defaultCwd: dir });
    await runtime.drain();
    const rows = await store.db.prepare("SELECT * FROM router_reports WHERE assignment_id=1").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "ready");
    assert.equal(delivered.length, 1);
    assert.equal(posted.length, 1);
  } finally {
    await runtime.dispose();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed settlement can be retried because it is not marked reported", async () => {
  const { dir, store, core } = await fixture();
  const runtime = makeRuntime(core, bridgeFactory(null, []));
  try {
    await runtime.dispatch({ actor: "agent", prompt: "do work", defaultCwd: dir });
    const original = store.run.bind(store);
    let fail = true;
    store.run = async (op, payload) => {
      if (op === "router.report.settle" && fail) {
        fail = false;
        throw new Error("transient settle failure");
      }
      return original(op, payload);
    };
    await assert.rejects(
      runtime.onReport(1, { status: "ready", summary: "retry me" }),
      /transient settle failure/,
    );
    const retried = await runtime.onReport(1, { status: "ready", summary: "retry me" });
    assert.equal(retried.ok, true);
    const rows = await store.db.prepare("SELECT * FROM router_reports WHERE assignment_id=1").all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].summary, "retry me");
  } finally {
    delete store.run;
    await runtime.dispose();
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cwd host resolves locally, remote stays worker-relative", async () => {
  const { dir, store, core } = await fixture();
  const posted = [];
  const runtime = makeRuntime(core, bridgeFactory(null, posted));
  try {
    await runtime.dispatch({
      actor: "agent",
      prompt: "do local work",
      cwd: { path: "work", machine: "host" },
      defaultCwd: dir,
    });
    assert.deepEqual(posted[0].cwd, { path: path.join(dir, "work"), machine: "host" });

    await runtime.dispatch({
      actor: "agent",
      prompt: "do remote work",
      cwd: { path: "work", machine: "remote" },
      defaultCwd: dir,
    });
    assert.deepEqual(posted[1].cwd, { path: "work", machine: "remote" });

    await runtime.dispatch({ actor: "agent", prompt: "use defaults", defaultCwd: dir });
    assert.equal(posted[2].cwd, null);

    const task = await store.db.prepare("SELECT cwd_path, cwd_machine FROM router_tasks WHERE id=2").get();
    assert.deepEqual(task, { cwd_path: "work", cwd_machine: "remote" });
  } finally {
    await runtime.dispose();
  }
});

test("bridge manager controls the single codebuddy unit", async () => {
  const calls = [];
  const manager = createBridgeManager({
    runSystemctl: async (args) => { calls.push(args); return { code: 0, stderr: "" }; },
  });
  assert.equal(manager.unit, "agent-bridge.service");
  await manager.start();
  await manager.stop();
  assert.deepEqual(calls, [
    ["start", "agent-bridge.service"],
    ["stop", "agent-bridge.service"],
  ]);

  const failing = createBridgeManager({
    runSystemctl: async () => ({ code: 5, stderr: "Unit not found" }),
  });
  await assert.rejects(() => failing.start(), /Unit not found/);
});

test("bridge stop refuses while any worker has active assignments", async () => {
  const { core } = await fixture();
  const calls = [];
  const runtime = makeRuntime(core, bridgeFactory(null, []), {
    bridgeManager: createBridgeManager({
      runSystemctl: async (args) => { calls.push(args); return { code: 0 }; },
    }),
  });
  try {
    await runtime.bridgeStop();
    assert.deepEqual(calls, [["stop", "agent-bridge.service"]]);
    runtime.active.set(1, { workerId: "codebuddy:1:1" });
    await assert.rejects(() => runtime.bridgeStop(), /active assignments/);
    assert.equal(calls.length, 1, "a refused stop never reaches systemctl");
  } finally {
    await runtime.dispose();
  }
});
