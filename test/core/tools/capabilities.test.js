"use strict";

// Capability contract (docs/agents/capabilities.md, docs/architecture-review.md F1).
// Phase 1 only wires goal.manage; these tests protect the shape that later
// tools will rely on: registry declares tags, the assembler returns exactly the
// declared subset, and unknown tags fail closed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTools } from "../../../core/tools/registry.js";
import { createToolGrants, toolGrantTags } from "../../../core/policy/index.js";

test("goal tools declare the goal.manage capability", async () => {
  const tools = await loadTools();
  for (const name of ["create_goal", "get_goal", "update_goal"]) {
    assert.deepEqual(tools.get(name).requires, ["goal.manage"], `${name} requires goal.manage`);
  }
});

test("the assembler returns only the requested tags", () => {
  const goal = {
    get() {},
    create() {},
    edit() {},
    pause() {},
    resume() {},
    complete() {},
    block() {},
  };
  const table = createToolGrants({ requires: ["goal.manage"], services: { goals: goal } });
  assert.deepEqual(Object.keys(table), ["goal.manage"]);
  assert.equal(typeof table["goal.manage"].get, "function");
  assert.equal(Object.isFrozen(table), true);
});

test("a missing service yields an unavailable capability, not a crash at assembly", () => {
  const table = createToolGrants({ requires: ["goal.manage"], services: {} });
  assert.throws(() => table["goal.manage"].get(), /grant "goal\.manage" is unavailable/);
});

test("unknown tags fail closed", () => {
  assert.throws(
    () => createToolGrants({ requires: ["nope.missing"], services: {} }),
    /unknown tool grant tag "nope\.missing"/,
  );
});

test("the declared tag catalog is explicit", () => {
  assert.deepEqual(toolGrantTags().sort(), [
    "a2a.call", "background.job", "browser.control", "code.run", "control.manage", "control.read",
    "delegation.fork", "delegation.interrupt", "delegation.list", "delegation.send", "delegation.spawn", "delegation.wait", "device.phone", "device.ui",
    "goal.manage", "interaction.approval", "interaction.plan", "interaction.question", "interaction.user-job",
    "lsp.query", "plan.mode", "router.dispatch", "schedule.manage", "slot.channel", "slot.proxy", "team.manage", "terminal.manage", "workflow.run",
  ]);
});
