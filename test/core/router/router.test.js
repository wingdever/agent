"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../../core/storage/store.js";
import { PageService, RouterRuntime } from "../../../core/router/index.js";
import { loadTools } from "../../../core/tools/registry.js";
import { createToolGrants } from "../../../core/capabilities.js";
import routerDispatchTool from "../../../tools/router/dispatch/run.js";

async function fixture(holder = "agent") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "router-runtime-test-"));
  const store = await createStore({ path: path.join(dir, "store.db") });
  await store._insertRow("workspaces", ["id", "folder_path", "folder_name"], [1, dir, "test"]);
  await store._insertRow("sessions", ["id", "workspace_id", "name"], [1, 1, "governance"]);
  let state = { router_holder: holder, governance_session_id: 1 };
  const workers = [{
    id: "codebuddy/default", type: "codebuddy", instance: "default", name: "CodeBuddy",
    description: "test worker", command: "codebuddy", args: ["--acp"], endpoint: "http://bridge.test",
  }];
  const core = { store, agent: { get: () => null } };
  core.pages = new PageService(core, {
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
      postAssignment: async ({ assignmentId, prompt, cwd }) => {
        posted.push({ assignmentId, prompt, cwd });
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
    };
    return client;
  };
}

function makeRuntime(core, createBridgeClient, overrides = {}) {
  return new RouterRuntime(core, {
    createBridgeClient,
    resumeParent: overrides.resumeParent || (async () => ({ content: "" })),
    logger: { warn: () => {}, info: () => {} },
  });
}

test("router_dispatch is registered with a router.dispatch grant", async () => {
  const tools = await loadTools();
  const tool = tools.get("router_dispatch");
  assert.ok(tool);
  assert.equal(tool.group, "agent");
  assert.equal(tool.mode, "both");
  assert.deepEqual(tool.requires, ["router.dispatch"]);

  const grants = createToolGrants({
    requires: ["router.dispatch"],
    runtime: { routerDispatch: async () => ({ worker: "worker-1" }) },
  });
  const result = await routerDispatchTool.run(
    { description: "probe", prompt: "do work" },
    { capabilities: grants },
  );
  assert.equal(result, "started worker-1");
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
    assert.equal(started.worker, "codebuddy/default-1");
    await runtime.drain();

    const task = await store.db.prepare("SELECT * FROM router_tasks WHERE id=1").get();
    const assignment = await store.db.prepare("SELECT * FROM router_assignments WHERE id=1").get();
    const report = await store.db.prepare("SELECT * FROM router_reports WHERE assignment_id=1").get();
    assert.equal(task.status, "ended");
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

test("a blocked report from the bridge settles as blocked", async () => {
  const { dir, store, core } = await fixture();
  const runtime = makeRuntime(core, bridgeFactory(
    () => ({ status: "blocked", summary: "worker ended without calling router_report" }),
    [],
  ));
  try {
    await runtime.dispatch({ actor: "agent", prompt: "do work", defaultCwd: dir });
    await runtime.drain();
    const report = await store.db.prepare("SELECT * FROM router_reports WHERE assignment_id=1").get();
    assert.equal(report.status, "blocked");
    assert.match(report.summary, /without calling router_report/);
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
    const opened = await runtime.chatOpen({ workerId: "codebuddy/default", cwd: dir });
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
