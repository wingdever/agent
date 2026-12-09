"use strict";

// G4 first leg: the main Agent creates a profile through ControlPlane, and a UI
// actor can remove it. Both paths use the same descriptor/policy/confirmation.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import { ControlPlane, UI_ACTOR, actorForAgent } from "../../../core/control-plane/index.js";
import defineAgentCommands from "../../../core/rpc/handlers/agents.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "control-profile-"));
  const agentsDir = path.join(dir, "agents");
  const assetsDir = path.join(dir, "assets", "agents");
  const baseDir = path.join(dir, "agent");
  const baseAssetsDir = path.join(dir, "assets", "agent");
  fs.mkdirSync(path.join(assetsDir, "main"), { recursive: true });
  fs.writeFileSync(path.join(assetsDir, "main", "config.json"), JSON.stringify({}));
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(path.join(baseDir, "config.json"), JSON.stringify({ identity: "base" }));
  const bindingsFile = path.join(dir, "user", "channel-bindings.json");
  return { dir, agentsDir, assetsDir, baseDir, baseAssetsDir, bindingsFile };
}

test("main Agent creates a profile; UI deletes it through the same contract", async () => {
  const fx = fixture();
  try {
    const rpc = new RpcRegistry({}, { strict: true });
    defineAgentCommands(rpc, {
      mainDir: path.join(fx.agentsDir, "main"),
      agentsDir: fx.agentsDir,
      assetsDir: fx.assetsDir,
      baseDir: fx.baseDir,
      baseAssetsDir: fx.baseAssetsDir,
      bindingsFile: fx.bindingsFile,
    });
    const control = new ControlPlane({ core: { config: {} }, rpc });
    const main = actorForAgent({ kind: "normal", sessionId: "s1", profileId: "main" });

    const created = await control.invoke("agent.upsert", {
      payload: { id: "g4-helper", name: "G4 Helper", persona: "Be concise.", tools: ["read"] },
    }, { actor: main });
    assert.equal(created.status, "confirmation_required");
    const saved = await control.confirm(created.confirmationId, main);
    assert.equal(saved.id, "g4-helper");
    assert.equal(fs.existsSync(path.join(fx.agentsDir, "g4-helper", "config.json")), true);

    const listed = await control.invoke("agent.list", {}, { actor: main });
    assert.ok(listed.agents.some((agent) => agent.id === "g4-helper"));

    const removed = await control.invoke("agent.delete", { id: "g4-helper" }, { actor: UI_ACTOR });
    assert.equal(removed.status, "confirmation_required");
    await control.confirm(removed.confirmationId, UI_ACTOR);
    assert.equal(fs.existsSync(path.join(fx.agentsDir, "g4-helper")), false);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});
