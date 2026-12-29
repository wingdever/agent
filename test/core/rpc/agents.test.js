"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import defineAgentCommands from "../../../core/rpc/handlers/agents.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-profiles-"));
  const agentsDir = path.join(dir, "agents");
  const mainDir = path.join(agentsDir, "main");
  const assetsDir = path.join(dir, "assets", "agents");
  const baseDir = path.join(dir, "agent");
  const baseAssetsDir = path.join(dir, "assets", "agent");
  fs.mkdirSync(path.join(assetsDir, "main"), { recursive: true });
  fs.writeFileSync(path.join(assetsDir, "main", "config.json"), JSON.stringify({}));
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(path.join(baseDir, "config.json"), JSON.stringify({ identity: "base identity", tools: ["bash"] }));
  const bindingsFile = path.join(dir, "user", "channel-bindings.json");
  return {
    dir,
    mainDir,
    agentsDir,
    bindingsFile,
    rpc() {
      const rpc = new RpcRegistry({});
      defineAgentCommands(rpc, { mainDir, agentsDir, assetsDir, baseDir, baseAssetsDir, bindingsFile });
      return rpc;
    },
  };
}

test("profiles are stored as agents/main/config.json and agents/<id>/config.json", async () => {
  const fx = fixture();
  try {
    const rpc = fx.rpc();
    const listedMain = await rpc.handle("agent.list", {});
    assert.equal(listedMain.main.toolsMode, "selected");
    assert.deepEqual(listedMain.agents, []);
    assert.equal((await rpc.handle("agent.get", {})).toolsMode, "selected");

    const main = await rpc.handle("agent.upsert", { payload: { name: "主智能", persona: "Be brief." } });
    assert.equal(main.persona, "Be brief.");
    assert.equal(main.toolsMode, "all", "an empty main tool list is the full default-visible set");
    assert.equal(fs.existsSync(path.join(fx.mainDir, "config.json")), true);
    assert.equal((await rpc.handle("agent.get", {})).persona, "Be brief.");

    const other = await rpc.handle("agent.upsert", {
      payload: { id: "helper", name: "助手", persona: "Be precise.", model: "model-x", effort: "low", tools: ["read"] },
    });
    assert.equal(other.id, "helper");
    assert.equal(other.toolsMode, "selected");
    assert.equal(fs.existsSync(path.join(fx.agentsDir, "helper", "config.json")), true);

    const listed = await rpc.handle("agent.list", {});
    assert.equal(listed.main.name, "主智能");
    assert.equal(listed.agents.length, 1);
    assert.equal(listed.agents[0].id, "helper");
    assert.equal((await rpc.handle("agent.get", { id: "helper" })).model, "model-x");

    assert.deepEqual(await rpc.handle("agent.delete", { id: "helper" }), { deleted: true });
    assert.equal((await rpc.handle("agent.list", {})).agents.length, 0);
    await assert.rejects(rpc.handle("agent.delete", {}), /main agent cannot be deleted/);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("bot upsert writes prompt/tools/loops as separate files and delete removes them", async () => {
  const fx = fixture();
  try {
    const rpc = fx.rpc();
    const hooks = [{ on: "model-call", slot: "after", target: "channel-send" }];
    const saved = await rpc.handle("agent.upsert", {
      payload: {
        id: "curator", name: "采集", persona: "Terse.", model: "m", effort: "high",
        tools: ["read", "web_fetch"], prompt: "Collect sources.", loops: hooks,
      },
    });
    const botDir = path.join(fx.agentsDir, "curator");
    assert.deepEqual(saved.tools, ["read", "web_fetch"]);
    assert.equal(saved.toolsMode, "selected");
    assert.deepEqual(saved.prompt, "Collect sources.");
    assert.deepEqual(saved.loops, hooks);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(botDir, "config.json"), "utf8")).tools,
      undefined,
      "tools.json is authoritative for bot agents"
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(botDir, "tools.json"), "utf8")), ["read", "web_fetch"]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(botDir, "config.json"), "utf8")).toolsMode, "selected");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(botDir, "loops.json"), "utf8")), hooks);
    assert.equal(fs.readFileSync(path.join(botDir, "instructions.md"), "utf8"), "Collect sources.");
    assert.equal(fs.existsSync(path.join(botDir, "prompt")), false, "new writes use instructions.md");

    const detail = await rpc.handle("agent.get", { id: "curator" });
    assert.deepEqual(detail.tools, ["read", "web_fetch"]);
    assert.deepEqual(detail.loops, hooks);
    assert.equal(detail.prompt, "Collect sources.");
    assert.deepEqual((await rpc.handle("agent.list", {})).agents[0].tools, ["read", "web_fetch"]);

    assert.deepEqual(await rpc.handle("agent.delete", { id: "curator" }), { deleted: true });
    assert.equal(fs.existsSync(botDir), false, "all profile files are removed");
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("instructions is a first-class profile field and bot instructions.md is preferred", async () => {
  const fx = fixture();
  try {
    const rpc = fx.rpc();
    await rpc.handle("agent.upsert", {
      payload: { name: "主智能", identity: "You are main.", persona: "Terse.", instructions: "Read first." },
    });
    assert.equal((await rpc.handle("agent.get", {})).instructions, "Read first.");

    await rpc.handle("agent.upsert", {
      payload: { id: "curator", name: "采集", instructions: "Collect sources.", prompt: "Legacy text." },
    });
    const botDir = path.join(fx.agentsDir, "curator");
    assert.equal(fs.readFileSync(path.join(botDir, "instructions.md"), "utf8"), "Collect sources.");
    assert.equal(fs.existsSync(path.join(botDir, "prompt")), false, "new writes use instructions.md");
    const detail = await rpc.handle("agent.get", { id: "curator" });
    assert.equal(detail.instructions, "Collect sources.");
    assert.equal(detail.instructionSections.preamble, "Collect sources.");
    assert.equal(detail.prompt, "Collect sources.", "prompt remains a compatibility alias");

    fs.writeFileSync(path.join(botDir, "prompt"), "Legacy text.");
    await rpc.handle("agent.upsert", { payload: { id: "curator", name: "采集", instructions: "" } });
    assert.equal(fs.readFileSync(path.join(botDir, "instructions.md"), "utf8"), "");
    assert.equal((await rpc.handle("agent.get", { id: "curator" })).instructions, "", "empty instructions.md clears the legacy prompt");
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("toolsMode can clear or expand a bot toolset without losing the saved list", async () => {
  const fx = fixture();
  try {
    const rpc = fx.rpc();
    await rpc.handle("agent.upsert", {
      payload: { id: "helper", name: "助手", toolsMode: "none", tools: ["read"] },
    });
    let detail = await rpc.handle("agent.get", { id: "helper" });
    assert.equal(detail.toolsMode, "none");
    assert.deepEqual(detail.tools, ["read"]);

    await rpc.handle("agent.upsert", {
      payload: { id: "helper", name: "助手", toolsMode: "all", tools: ["read"] },
    });
    detail = await rpc.handle("agent.get", { id: "helper" });
    assert.equal(detail.toolsMode, "all");
    assert.deepEqual(detail.tools, ["read"], "the saved list stays available if the mode changes back");

    await assert.rejects(
      rpc.handle("agent.upsert", { payload: { id: "helper", name: "助手", toolsMode: "every" } }),
      /toolsMode|one of/
    );
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("bot upsert rejects invalid hooks before writing any file", async () => {
  const fx = fixture();
  try {
    const rpc = fx.rpc();
    await assert.rejects(
      rpc.handle("agent.upsert", {
        payload: { id: "bad", name: "x", loops: [{ on: "nope", slot: "after", target: "channel-send" }] },
      }),
      /is not an existing core node/
    );
    assert.equal(fs.existsSync(path.join(fx.agentsDir, "bad")), false);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("agent upsert validates id and effort", async () => {
  const fx = fixture();
  try {
    const rpc = fx.rpc();
    await assert.rejects(
      rpc.handle("agent.upsert", { payload: { id: "Bad ID", name: "x" } }),
      /id must be lower-case/
    );
    await assert.rejects(
      rpc.handle("agent.upsert", { payload: { id: "good", name: "x", effort: "extreme" } }),
      /effort must be low, medium or high/
    );
    await assert.rejects(
      rpc.handle("agent.upsert", { payload: { id: "good" } }),
      /name is required/
    );
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("description is a first-class profile field in config.json, agent.get and agent.list", async () => {
  const fx = fixture();
  try {
    const rpc = fx.rpc();
    const mainDescription = "通用问答，在其它专门智能体都不匹配时兜底。";
    await rpc.handle("agent.upsert", { payload: { name: "主智能", description: mainDescription } });
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.mainDir, "config.json"), "utf8")).description, mainDescription);
    assert.equal((await rpc.handle("agent.get", {})).description, mainDescription);
    assert.equal((await rpc.handle("agent.list", {})).main.description, mainDescription);

    const botDescription = "知识库问答。用于：查知识点；不用于：其它请求。";
    await rpc.handle("agent.upsert", {
      payload: { id: "kb-answer", name: "知识库问答", description: botDescription },
    });
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(fx.agentsDir, "kb-answer", "config.json"), "utf8")).description,
      botDescription
    );
    assert.equal((await rpc.handle("agent.get", { id: "kb-answer" })).description, botDescription);
    assert.equal((await rpc.handle("agent.list", {})).agents[0].description, botDescription);

    await assert.rejects(
      rpc.handle("agent.upsert", { payload: { id: "kb-answer", name: "知识库问答", description: 42 } }),
      /payload\.description.*must be a string/
    );
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("preloadedSkills is a first-class profile field in config.json, agent.get and agent.list", async () => {
  const fx = fixture();
  try {
    const rpc = fx.rpc();
    const skills = ["kb-tree-core", "kb-tree-aux"];
    await rpc.handle("agent.upsert", {
      payload: { id: "kb-answer", name: "知识库问答", preloadedSkills: skills },
    });
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(fx.agentsDir, "kb-answer", "config.json"), "utf8")).preloadedSkills,
      skills
    );
    assert.deepEqual((await rpc.handle("agent.get", { id: "kb-answer" })).preloadedSkills, skills);
    assert.deepEqual((await rpc.handle("agent.list", {})).agents[0].preloadedSkills, skills);

    await assert.rejects(
      rpc.handle("agent.upsert", { payload: { id: "kb-answer", name: "知识库问答", preloadedSkills: "kb-tree-core" } }),
      /payload\.preloadedSkills.*must be a array/
    );
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("a profile bound to a channel cannot be deleted", async () => {
  const fx = fixture();
  try {
    const rpc = fx.rpc();
    await rpc.handle("agent.upsert", { payload: { id: "helper", name: "助手" } });
    fs.mkdirSync(path.dirname(fx.bindingsFile), { recursive: true });
    fs.writeFileSync(fx.bindingsFile, JSON.stringify({ bot: "helper" }));
    await assert.rejects(rpc.handle("agent.delete", { id: "helper" }), /bound to channel bot/);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});
