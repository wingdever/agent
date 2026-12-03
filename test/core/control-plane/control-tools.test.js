"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTools } from "../../../core/tools/registry.js";
import { createToolGrants } from "../../../core/policy/index.js";
import { ControlPlane } from "../../../core/control-plane/index.js";
import { RpcRegistry } from "../../../core/rpc/registry.js";

function controlToolNames() {
  return ["control_list", "control_describe", "control_invoke", "control_history"];
}

test("the control tool pack is discovered with the expected grants", async () => {
  const tools = await loadTools();
  for (const name of controlToolNames()) {
    const tool = tools.get(name);
    assert.ok(tool, "missing tool " + name);
    assert.equal(tool.packageName, "control");
    assert.ok(Array.isArray(tool.requires));
    assert.ok(tool.requires.includes(name === "control_invoke" ? "control.manage" : "control.read"));
  }
});

test("control grants derive an actor from the session, not from tool arguments", async () => {
  const rpc = new RpcRegistry({});
  rpc.define({
    name: "test.read",
    params: { type: "object", properties: {}, additionalProperties: false },
    kind: "read",
    scopes: ["control.read"],
    expose: { ui: true, agent: true, remote: false },
    handler: () => ({ ok: true }),
  });
  const controlPlane = new ControlPlane({ core: {}, rpc });
  const mainAgent = { kind: "normal", sessionId: "1", profile: { id: "main" } };
  const grants = createToolGrants({
    requires: ["control.manage"],
    services: { controlPlane },
    agent: mainAgent,
    runtime: { sessionId: "1" },
  });
  const grant = grants["control.manage"];
  assert.ok(grant);
  assert.equal(typeof grant.invoke, "function");
  assert.equal(typeof grant.confirm, "function");
  assert.ok((await grant.catalog()).some((command) => command.name === "test.read"));

  const subagent = { kind: "subagent", sessionId: "2", profile: { id: "main" } };
  const subGrants = createToolGrants({
    requires: ["control.manage"],
    services: { controlPlane },
    agent: subagent,
    runtime: { sessionId: "2" },
  });
  assert.deepEqual(await subGrants["control.manage"].catalog(), []);
});

test("control.read grant cannot invoke commands", async () => {
  const rpc = new RpcRegistry({});
  rpc.define({
    name: "test.read",
    params: { type: "object", properties: {}, additionalProperties: false },
    kind: "read",
    scopes: ["control.read"],
    expose: { ui: true, agent: true, remote: false },
    handler: () => ({ ok: true }),
  });
  const controlPlane = new ControlPlane({ core: {}, rpc });
  const grants = createToolGrants({
    requires: ["control.read"],
    services: { controlPlane },
    agent: { kind: "normal", sessionId: "1", profile: { id: "main" } },
    runtime: { sessionId: "1" },
  });
  assert.equal(grants["control.read"].invoke, undefined);
  assert.equal(grants["control.read"].confirm, undefined);
});
