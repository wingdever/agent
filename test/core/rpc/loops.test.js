"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import defineCatalogCommands from "../../../core/rpc/handlers/catalog.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loops-profiles-"));
  const agentsDir = path.join(dir, "agents");
  fs.mkdirSync(path.join(agentsDir, "main"), { recursive: true });
  fs.writeFileSync(path.join(agentsDir, "main", "config.json"), JSON.stringify({}));
  fs.mkdirSync(path.join(agentsDir, "assistant"), { recursive: true });
  fs.writeFileSync(path.join(agentsDir, "assistant", "config.json"), JSON.stringify({
    identity: "assistant",
    translate: { enabled: true },
    tools: [],
  }));
  const core = {
    config: { readSettings: () => ({ translate: { enabled: false } }) },
  };
  const rpc = new RpcRegistry(core);
  defineCatalogCommands(rpc, { agentsDir });
  return { dir, agentsDir, rpc };
}

const hook = { on: "model-call", slot: "after", target: "channel-send" };

test("loops.get defaults to main and can read a bot profile by id", async () => {
  const fx = fixture();
  try {
    const main = await fx.rpc.handle("loops.get", {});
    assert.equal(main.id, "main");
    assert.deepEqual(main.hooks, []);

    const bot = await fx.rpc.handle("loops.get", { id: "assistant" });
    assert.equal(bot.id, "assistant");
    assert.deepEqual(bot.hooks, []);
    assert.equal(bot.translateEnabled, true, "bot translate comes from its profile");
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("loops.upsert writes main and bot hooks to their own loops.json", async () => {
  const fx = fixture();
  try {
    const mainSaved = await fx.rpc.handle("loops.upsert", { payload: { hooks: [hook] } });
    assert.equal(mainSaved.id, "main");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fx.agentsDir, "main", "loops.json"), "utf8")), [hook]);

    const botSaved = await fx.rpc.handle("loops.upsert", {
      id: "assistant",
      payload: { hooks: [] },
    });
    assert.equal(botSaved.id, "assistant");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fx.agentsDir, "assistant", "loops.json"), "utf8")), []);
    assert.deepEqual((await fx.rpc.handle("loops.get", { id: "assistant" })).hooks, []);
    assert.deepEqual((await fx.rpc.handle("loops.get", {})).hooks, [hook], "main is untouched");

    await assert.rejects(
      fx.rpc.handle("loops.upsert", {  id: "missing", payload: { hooks: [] } }),
      /unknown agent "missing"/
    );
    await assert.rejects(
      fx.rpc.handle("loops.get", { id: "../escape" }),
      /invalid agent id/
    );
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});
