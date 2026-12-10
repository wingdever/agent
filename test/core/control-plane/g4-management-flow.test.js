"use strict";

// G4 management chain through one contract: profile -> channel binding ->
// model -> permissions -> Task dispatch -> Task readback. Schedule_* and report
// reading are existing tool surfaces and are not duplicated here.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import { ControlPlane, actorForAgent } from "../../../core/control-plane/index.js";
import defineAgentCommands from "../../../core/rpc/handlers/agents.js";
import defineChannelCommands from "../../../core/rpc/handlers/channels.js";
import defineConfigCommands from "../../../core/rpc/handlers/config.js";
import defineRouterCommands from "../../../core/rpc/handlers/router.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "control-g4-"));
  const agentsDir = path.join(dir, "agents");
  const assetsDir = path.join(dir, "assets", "agents");
  const baseDir = path.join(dir, "agent");
  const baseAssetsDir = path.join(dir, "assets", "agent");
  fs.mkdirSync(path.join(assetsDir, "main"), { recursive: true });
  fs.writeFileSync(path.join(assetsDir, "main", "config.json"), JSON.stringify({}));
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(path.join(baseDir, "config.json"), JSON.stringify({ identity: "base" }));
  const configFile = path.join(dir, "channels.json");
  const bindingsFile = path.join(dir, "user", "channel-bindings.json");
  fs.writeFileSync(configFile, JSON.stringify({
    channels: [{
      id: "ch-1",
      platform: { basic: { type: "feishu", enabled: true }, credentials: {}, options: {} },
      consumer: { basic: { enabled: true, servicePort: 18766 } },
    }],
  }));
  fs.mkdirSync(path.dirname(bindingsFile), { recursive: true });
  fs.writeFileSync(bindingsFile, JSON.stringify({}));
  const settings = {};
  const permissions = {};
  const config = {
    readSettings: () => Object.assign({}, settings),
    writeSettings: (payload) => Object.assign(settings, payload),
    readProviders: () => [],
    writeProviders: () => [],
    permissionsSnapshot: () => Object.assign({}, permissions),
    writePermissionsRaw: (payload) => Object.assign(permissions, payload),
    writeBashPolicyRaw: () => ({}),
    writeFsPolicyRaw: () => ({}),
  };
  const tasks = [];
  const router = {
    dispatch: async ({ workspace_id, instance, description, prompt }) => {
      const worker = `codebuddy:${workspace_id}:${instance}`;
      const task = { taskId: "task-1", assignmentId: "asg-1", worker, description, prompt };
      tasks.push(task);
      return task;
    },
  };
  const routerService = {
    tasksOf: () => tasks,
    listWorkers: () => [{ id: "w1", status: "idle" }],
  };
  const core = { config, router, routerService };
  return { dir, agentsDir, assetsDir, baseDir, baseAssetsDir, configFile, bindingsFile, core, tasks };
}

function build(fx) {
  const rpc = new RpcRegistry(fx.core, { strict: true });
  defineAgentCommands(rpc, {
    mainDir: path.join(fx.agentsDir, "main"),
    agentsDir: fx.agentsDir,
    assetsDir: fx.assetsDir,
    baseDir: fx.baseDir,
    baseAssetsDir: fx.baseAssetsDir,
    bindingsFile: fx.bindingsFile,
  });
  defineChannelCommands(rpc, { configFile: fx.configFile, bindingsFile: fx.bindingsFile, agentsDir: fx.agentsDir });
  defineConfigCommands(rpc);
  defineRouterCommands(rpc);
  const control = new ControlPlane({ core: fx.core, rpc });
  fx.core.controlPlane = control;
  return control;
}

test("main Agent runs profile, channel, model, permissions and Task through one contract", async () => {
  const fx = fixture();
  try {
    const control = build(fx);
    const main = actorForAgent({ kind: "normal", sessionId: "g4", profileId: "main" });

    async function run(name, params) {
      const challenge = await control.invoke(name, params, { actor: main });
      assert.equal(challenge.status, "confirmation_required", name + " should ask first");
      return control.confirm(challenge.confirmationId, main);
    }

    await run("agent.upsert", {
      payload: { id: "g4-helper", name: "G4 Helper", model: "model-a", tools: ["read"] },
    });
    assert.equal(fs.existsSync(path.join(fx.agentsDir, "g4-helper", "config.json")), true);

    const bound = await run("channel.setAgent", { id: "ch-1", agent: "g4-helper" });
    assert.equal(bound.agent, "g4-helper");
    const bindings = JSON.parse(fs.readFileSync(fx.bindingsFile, "utf8"));
    assert.deepEqual(bindings["ch-1"], { mode: "agent", agent: "g4-helper" });

    await run("agent.upsert", { payload: { id: "g4-helper", name: "G4 Helper", model: "model-b" } });
    assert.equal((await control.invoke("agent.get", { id: "g4-helper" }, { actor: main })).model, "model-b");

    await run("config.set", { payload: { stream: true } });
    assert.equal((await control.invoke("config.get", {}, { actor: main })).stream, true);

    await run("config.permissions.upsert", { payload: { defaultPolicy: "ask" } });
    assert.equal((await control.invoke("config.permissions.get", {}, { actor: main })).defaultPolicy, "ask");

    const started = await run("router.task_dispatch", {
      workspace_id: 1, instance: 1, description: "G4 task", prompt: "write the report",
    });
    assert.equal(started.taskId, "task-1");

    const listed = await control.invoke("router.tasks", {}, { actor: main });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].description, "G4 task");
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});
