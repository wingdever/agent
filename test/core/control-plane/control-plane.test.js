"use strict";

// Control-plane contract: every strict RPC command has a policy, actors are
// checked before handlers run, and a high-risk write cannot execute without a
// server-issued challenge.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRpc } from "../../../core/rpc/index.js";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import { ControlPlane, UI_ACTOR, actorForAgent, serviceActor } from "../../../core/control-plane/index.js";
import { COMMAND_POLICIES } from "../../../core/control-plane/policy.js";
import { createStore } from "../../../core/storage/store.js";

function writeCommand(rpc, { name = "test.write", calls } = {}) {
  rpc.define({
    name,
    params: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
      additionalProperties: false,
    },
    kind: "write",
    risk: "high",
    scopes: ["test.write"],
    confirmation: "explicit",
    expose: { ui: true, agent: true, remote: false },
    audit: { mode: "summary" },
    handler: (_core, params) => {
      calls.push(params.value);
      return { written: params.value };
    },
  });
}

test("strict RPC registry requires a policy for every command", async () => {
  const core = {};
  const rpc = await createRpc(core);
  assert.ok(rpc.commands.size >= 87);
  assert.ok(rpc.controlPlane instanceof ControlPlane);
  for (const name of rpc.commands.keys()) {
    assert.ok(COMMAND_POLICIES[name], "missing policy for " + name);
  }
  const catalog = await rpc.handle("control.catalog", {}, { actor: UI_ACTOR });
  assert.ok(catalog.some((command) => command.name === "agent.upsert"));
  assert.ok(catalog.some((command) => command.name === "control.catalog"));
});

test("control catalog hides commands the actor cannot use", async () => {
  const core = {};
  const rpc = await createRpc(core);
  const readOnly = { kind: "agent", id: "session:1", sessionId: "1", profileId: "some-profile", scopes: ["control.read"] };
  const catalog = await rpc.handle("control.catalog", {}, { actor: readOnly });
  assert.ok(catalog.every((command) => command.expose.agent === true));
  assert.ok(!catalog.some((command) => command.name === "chat.send"));
  assert.ok(!catalog.some((command) => command.name === "config.permissions.upsert"));
});

test("service actor sees only host commands and cannot see UI chat commands", async () => {
  const core = {};
  const rpc = await createRpc(core);
  const catalog = rpc.controlPlane.catalog(serviceActor());
  const names = catalog.map((command) => command.name);
  assert.ok(names.includes("host.session.create"));
  assert.ok(names.includes("host.chat"));
  assert.ok(names.includes("host.interaction.respond"));
  assert.ok(!names.includes("chat.send"));
  assert.ok(!names.includes("session.create"));
  assert.ok(!names.includes("control.catalog"));
  assert.ok(catalog.every((command) => command.expose.service === true));
});

test("high-risk write returns a challenge and executes only once after confirmation", async () => {
  const calls = [];
  const rpc = new RpcRegistry({});
  writeCommand(rpc, { calls });
  const control = new ControlPlane({ core: {}, rpc });
  const actor = { kind: "ui", id: "tester", scopes: ["test.write"] };

  const first = await control.invoke("test.write", { value: "one" }, { actor });
  assert.equal(first.status, "confirmation_required");
  assert.equal(calls.length, 0);
  assert.ok(first.confirmationId);

  const second = await control.invoke("test.write", { value: "one" }, {
    actor,
    confirmationId: first.confirmationId,
  });
  assert.deepEqual(second, { written: "one" });
  assert.equal(calls.length, 1);

  await assert.rejects(
    () => control.invoke("test.write", { value: "one" }, { actor, confirmationId: first.confirmationId }),
    /unknown or already consumed confirmation/,
  );
});

test("authorization fails before the handler and before any side effect", async () => {
  const calls = [];
  const rpc = new RpcRegistry({});
  writeCommand(rpc, { calls });
  const control = new ControlPlane({ core: {}, rpc });
  const actor = { kind: "agent", id: "session:1", sessionId: "1", profileId: "main", scopes: [] };

  await assert.rejects(
    () => control.invoke("test.write", { value: "nope" }, { actor }),
    /scope denied/,
  );
  assert.equal(calls.length, 0);
});

test("preview is redacted and does not execute a write", async () => {
  const calls = [];
  const rpc = new RpcRegistry({});
  writeCommand(rpc, { calls });
  const control = new ControlPlane({ core: {}, rpc });
  const actor = { kind: "ui", id: "tester", scopes: ["test.write"] };
  const preview = await control.invoke("test.write", { value: "secret" }, { actor, dryRun: true });
  assert.equal(preview.status, "preview");
  assert.equal(calls.length, 0);
});

test("write audit records actor, command and redacted params", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "control-audit-"));
  const store = await createStore({ path: path.join(dir, "store.db") });
  try {
    const calls = [];
    const rpc = new RpcRegistry({});
    writeCommand(rpc, { calls });
    const control = new ControlPlane({ core: { store }, rpc });
    const actor = { kind: "ui", id: "tester", scopes: ["test.write"] };
    const first = await control.invoke("test.write", { value: "audited" }, { actor });
    await control.invoke("test.write", { value: "audited" }, { actor, confirmationId: first.confirmationId });
    const rows = await control.history(UI_ACTOR, { limit: 10 });
    assert.ok(rows.some((row) => row.command === "test.write" && row.status === "ok"));
    assert.ok(rows.every((row) => row.actor_id === "tester"));
    assert.ok(rows.some((row) => row.params_json.includes("audited")));
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("main Agent reaches management handlers; subagent is denied before them", async () => {
  const core = {};
  const rpc = await createRpc(core);
  const main = actorForAgent({ kind: "normal", sessionId: "1", profileId: "main" });
  const sub = actorForAgent({ kind: "subagent", sessionId: "2", profileId: "main" });

  const challenge = await rpc.handle("agent.upsert", { payload: { id: "Bad ID" } }, { actor: main });
  assert.equal(challenge.status, "confirmation_required");
  await assert.rejects(
    () => core.controlPlane.confirm(challenge.confirmationId, main),
    /invalid agent/,
  );

  await assert.rejects(
    () => rpc.handle("agent.upsert", { payload: { id: "Bad ID" } }, { actor: sub }),
    /scope denied/,
  );
});
