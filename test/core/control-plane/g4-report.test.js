"use strict";

// G4 report leg: the management actor reads Task assignments and their report
// summaries through the same router.tasks command that the router UI uses.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../../core/storage/store.js";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import { ControlPlane, actorForAgent } from "../../../core/control-plane/index.js";
import defineRouterCommands from "../../../core/rpc/handlers/router.js";
import { RouterService } from "../../../core/router/index.js";

test("main Agent reads a Task report through router.tasks", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "control-report-"));
  const store = await createStore({ path: path.join(dir, "store.db") });
  try {
    await store._insertRow("router_tasks", ["id", "title", "prompt", "status"], [1, "probe", "do work", "ended"]);
    await store._insertRow("router_assignments", ["id", "task_id", "worker_id", "status"], [1, 1, "worker-1", "ended"]);
    await store._insertRow("router_reports", ["id", "assignment_id", "status", "summary"], [1, 1, "ready", "done"]);
    const core = {
      store,
      routerService: new RouterService({ store }, {
        readRouter: () => ({ router_holder: "agent", governance_session_id: 1 }),
        readWorkers: () => [],
      }),
    };
    const rpc = new RpcRegistry(core, { strict: true });
    defineRouterCommands(rpc);
    const control = new ControlPlane({ core, rpc });
    const main = actorForAgent({ kind: "normal", sessionId: "g4", profileId: "main" });

    const tasks = await control.invoke("router.tasks", {}, { actor: main });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].taskId, 1);
    assert.equal(tasks[0].assignments[0].reportStatus, "ready");
    assert.equal(tasks[0].assignments[0].summary, "done");
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
