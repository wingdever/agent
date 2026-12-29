"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  mainProfile,
  effectiveSettings,
  loadAgentProfile,
  chatOptions,
  deriveChildProfile,
  profileSnapshot,
  profileFromSnapshot,
  profileWriteFiles,
} from "../../lib/agent-profile/index.js";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-global-"));
  const mainFile = path.join(dir, "agent", "config.json");
  const assetsFile = path.join(dir, "assets", "agent", "config.json");
  const settingsFile = path.join(dir, "user", "settings.json");
  fs.mkdirSync(path.dirname(assetsFile), { recursive: true });
  fs.writeFileSync(assetsFile, JSON.stringify({ identity: "default identity", persona: "", effort: "high", tools: [] }));
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify({ provider: "p1", model: "m1", effort: "low", stream: true }));
  return { dir, mainFile, assetsFile, settingsFile };
}

test("an empty main profile is materialized from assets exactly once", () => {
  const fx = fixture();
  try {
    const first = mainProfile({ mainFile: fx.mainFile, assetsFile: fx.assetsFile });
    assert.equal(first.identity, "default identity");
    assert.equal(first.toolsMode, "all", "an empty main profile means the default visible set");
    assert.equal(fs.existsSync(fx.mainFile), true);
    fs.writeFileSync(fx.mainFile, JSON.stringify({ identity: "edited" }));
    assert.equal(mainProfile({ mainFile: fx.mainFile, assetsFile: fx.assetsFile }).identity, "edited");
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("agent fields come from the profile, settings.json is never rewritten", () => {
  const fx = fixture();
  try {
    // Legacy settings.json still carries agent fields; the profile wins and
    // settings.json is left untouched (no migration writes).
    const merged = effectiveSettings({ settingsFile: fx.settingsFile, mainFile: fx.mainFile, assetsFile: fx.assetsFile });
    assert.equal(merged.identity, "default identity");
    assert.equal(merged.effort, "high", "profile value wins over settings");
    assert.equal(merged.stream, true, "field absent from profile falls back to settings");

    const settings = JSON.parse(fs.readFileSync(fx.settingsFile, "utf8"));
    assert.equal(settings.provider, "p1", "settings.json was not rewritten");
    const main = JSON.parse(fs.readFileSync(fx.mainFile, "utf8"));
    assert.equal(main.identity, "default identity");
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

function agentFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-agent-"));
  const agentDir = path.join(dir, "agents", "wingbot");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "config.json"), JSON.stringify({
    identity: "You are wingbot.", model: "gpt-x", effort: "high", persona: "from config",
  }));
  fs.writeFileSync(path.join(agentDir, "loops.json"), JSON.stringify([
    { on: "model-call", slot: "after", target: "builtin.channel-send" },
  ]));
  fs.writeFileSync(path.join(agentDir, "prompt"), "You are a QQ bot.");
  fs.writeFileSync(path.join(agentDir, "tools.json"), JSON.stringify(["bash", "read"]));
  // Child profiles inherit model/tool defaults from the base. Keep that base
  // inside the fixture so a deployment-level provider in agent/config.json
  // cannot leak into these expectations.
  const baseDir = path.join(dir, "agent");
  const baseAssetsDir = path.join(dir, "assets", "agent");
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(baseAssetsDir, { recursive: true });
  const baseConfig = JSON.stringify({ identity: "base identity", persona: "", tools: [] });
  fs.writeFileSync(path.join(baseDir, "config.json"), baseConfig);
  fs.writeFileSync(path.join(baseAssetsDir, "config.json"), baseConfig);
  return { dir, agentDir, baseDir, baseAssetsDir };
}

test("loadAgentProfile reads the full agents/<name>/ directory", () => {
  const fx = agentFixture();
  try {
    const profile = loadAgentProfile("wingbot", {
      agentsDir: path.join(fx.dir, "agents"), baseDir: fx.baseDir, baseAssetsDir: fx.baseAssetsDir,
    });
    assert.equal(profile.id, "wingbot");
    assert.equal(profile.config.model, "gpt-x");
    assert.deepEqual(profile.loops, [{ on: "model-call", slot: "after", target: "builtin.channel-send" }]);
    assert.equal(profile.instructions, "You are a QQ bot.");
    assert.equal(profile.prompt, "You are a QQ bot.", "prompt is kept as a legacy alias");
    assert.deepEqual(profile.tools, { mode: "selected", names: ["bash", "read"] });
    assert.deepEqual(profile.toolNames, ["bash", "read"]);
    assert.equal(profile.toolsMode, "selected");
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("instructions.md is preferred over legacy prompt unless config overrides it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-instructions-"));
  const agentDir = path.join(dir, "agents", "curator");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "prompt"), "legacy prompt");
  fs.writeFileSync(path.join(agentDir, "instructions.md"), "## Policy\n\nNew rule.");
  try {
    const profile = loadAgentProfile("curator", { agentsDir: path.join(dir, "agents") });
    assert.equal(profile.instructions, "## Policy\n\nNew rule.");
    assert.equal(profile.instructionSections.policy, "New rule.");

    // An explicit config string is an override, not a second copy.
    fs.writeFileSync(path.join(agentDir, "config.json"), JSON.stringify({ instructions: "config instructions" }));
    const overridden = loadAgentProfile("curator", { agentsDir: path.join(dir, "agents") });
    assert.equal(overridden.instructions, "config instructions");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("loadAgentProfile rejects invalid names and missing agents fall back to the base profile", () => {
  const fx = agentFixture();
  try {
    fs.writeFileSync(path.join(fx.baseDir, "config.json"), JSON.stringify({ identity: "base identity", tools: ["bash"] }));
    assert.throws(() => loadAgentProfile("../escape", { agentsDir: path.join(fx.dir, "agents") }), /invalid agent name/);
    const bare = loadAgentProfile("empty", {
      agentsDir: path.join(fx.dir, "agents"), baseDir: fx.baseDir, baseAssetsDir: fx.baseAssetsDir,
    });
    assert.equal(bare.id, "empty");
    assert.deepEqual(bare.loops, []);
    assert.deepEqual(bare.tools, { mode: "selected", names: ["bash"] });
    assert.equal(bare.toolsMode, "selected");
    assert.equal(bare.identity, "base identity");
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("an explicit empty bot allowlist stays empty instead of inheriting all tools", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-empty-tools-"));
  const agentDir = path.join(dir, "agents", "emptybot");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "tools.json"), JSON.stringify([]));
  try {
    const profile = loadAgentProfile("emptybot", { agentsDir: path.join(dir, "agents") });
    assert.equal(profile.toolsDeclared, true);
    assert.deepEqual(profile.tools, { mode: "none", names: [] });
    // Identity/model can still fall back to the base profile; only the tool
    // allowlist is explicitly empty.
    assert.deepEqual(chatOptions(profile).toolNames, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("toolsMode none and all override the selected list", () => {
  assert.deepEqual(chatOptions({ toolsMode: "none", tools: ["bash"] }).toolNames, []);
  assert.equal(chatOptions({ toolsMode: "all", tools: ["bash"] }).toolNames, undefined);
  assert.deepEqual(chatOptions({ toolsMode: "selected", tools: ["bash"] }).toolNames, ["bash"]);
  // Legacy flat main with an empty list still means the default visible set.
  assert.equal(chatOptions({ tools: [] }).toolNames, undefined);
});

test("chatOptions accepts both flat and full agent profiles", () => {
  const fx = agentFixture();
  try {
    const full = loadAgentProfile("wingbot", {
      agentsDir: path.join(fx.dir, "agents"), baseDir: fx.baseDir, baseAssetsDir: fx.baseAssetsDir,
    });
    assert.deepEqual(chatOptions(full), {
      identity: "You are wingbot.",
      persona: "from config",
      instructions: "You are a QQ bot.",
      model: "gpt-x",
      effort: "high",
      toolNames: ["bash", "read"],
    });
    assert.deepEqual(chatOptions({ persona: "flat", instructions: "do it", model: "m", tools: ["x"] }), {
      persona: "flat", instructions: "do it", model: "m", toolNames: ["x"],
    });
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("nested credentials in settings merge with agent-owned config", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-creds-"));
  const mainFile = path.join(dir, "agent", "config.json");
  const assetsFile = path.join(dir, "assets", "agent", "config.json");
  const settingsFile = path.join(dir, "user", "settings.json");
  fs.mkdirSync(path.dirname(mainFile), { recursive: true });
  fs.mkdirSync(path.dirname(assetsFile), { recursive: true });
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(assetsFile, JSON.stringify({ identity: "main" }));
  fs.writeFileSync(mainFile, JSON.stringify({
    identity: "main",
    translate: { enabled: true, model: "trans-model", baseUrl: "http://trans" },
    web: { tavily: { baseUrl: "http://tavily" } },
  }));
  fs.writeFileSync(settingsFile, JSON.stringify({
    translate: { apiKey: "secret-trans" },
    web: { tavilyApiKey: "secret-tavily" },
  }));
  try {
    const merged = effectiveSettings({ settingsFile, mainFile, assetsFile });
    assert.equal(merged.translate.model, "trans-model", "config from profile");
    assert.equal(merged.translate.apiKey, "secret-trans", "credential from settings");
    assert.equal(merged.web.tavily.baseUrl, "http://tavily");
    assert.equal(merged.web.tavilyApiKey, "secret-tavily");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("loadAgentProfile materializes a bot agent from assets once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-assets-"));
  const agentsDir = path.join(dir, "agents");
  const assetsDir = path.join(dir, "assets", "agents");
  const template = path.join(assetsDir, "sample");
  fs.mkdirSync(template, { recursive: true });
  fs.writeFileSync(path.join(template, "config.json"), JSON.stringify({ model: "from-assets" }));
  fs.writeFileSync(path.join(template, "loops.json"), JSON.stringify([{ on: "x", slot: "after", target: "y" }]));
  fs.writeFileSync(path.join(template, "prompt"), "hello from assets");
  try {
    const first = loadAgentProfile("sample", { agentsDir, assetsDir });
    assert.equal(first.config.model, "from-assets");
    assert.equal(first.instructions, "hello from assets");
    assert.equal(first.prompt, "hello from assets");
    assert.equal(fs.existsSync(path.join(agentsDir, "sample", "config.json")), true);
    // User edits are not overwritten on later loads.
    fs.writeFileSync(path.join(agentsDir, "sample", "config.json"), JSON.stringify({ model: "edited" }));
    const second = loadAgentProfile("sample", { agentsDir, assetsDir });
    assert.equal(second.config.model, "edited");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("loadAgentProfile exposes workspace, AgentCard metadata and tool permissions", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-extra-"));
  const agentDir = path.join(dir, "agents", "coder");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "config.json"), JSON.stringify({
    workspace: "/srv/project",
    meta: {
      name: "Coder",
      description: "Writes code",
      version: "1.2.3",
      skills: [
        { id: "code", name: "Code", description: "General coding", tags: ["code"], inputModes: ["text/plain"] },
      ],
    },
    permissions: { autonomy: "autonomous", tools: { bash: "allow", read: "deny", broken: "nope" } },
  }));
  try {
    const profile = loadAgentProfile("coder", { agentsDir: path.join(dir, "agents") });
    assert.equal(profile.workspace, "/srv/project");
    assert.equal(profile.meta.name, "Coder");
    assert.equal(profile.meta.description, "Writes code");
    assert.equal(profile.meta.version, "1.2.3");
    assert.deepEqual(profile.meta.skills, [{
      id: "code", name: "Code", description: "General coding",
      tags: ["code"], examples: [], inputModes: ["text/plain"], outputModes: [],
    }]);
    assert.equal(profile.permissions.autonomy, "autonomous");
    assert.deepEqual(profile.permissions.tools, { bash: "allow", read: "deny", broken: "ask" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("child profiles inherit core fields but never hooks or translation", () => {
  const parent = {
    version: 1,
    id: "qq-bot",
    source: "bot",
    parentId: null,
    identity: "parent identity",
    persona: "parent persona",
    instructions: "parent instructions",
    model: { provider: "p", name: "m", effort: "high", stream: false, reasoningControl: "" },
    translate: { enabled: true, model: "trans" },
    tools: { mode: "selected", names: ["read"] },
    hooks: { mode: "replace", entries: [{ on: "model-call", slot: "after", target: "channel-send" }], scope: "tree" },
    permissions: { autonomy: "default" },
    meta: { name: "QQ bot", description: "" },
  };
  const child = deriveChildProfile(parent, { id: "child:qq-bot:1", name: "worker" });
  assert.equal(child.source, "child");
  assert.equal(child.parentId, "qq-bot");
  assert.equal(child.identity, "parent identity");
  assert.deepEqual(child.model, parent.model);
  assert.deepEqual(child.tools, parent.tools);
  assert.deepEqual(child.hooks, { mode: "none", entries: [], scope: "tree" });
  assert.equal(child.translate.enabled, false);
  assert.equal(child.permissions.autonomy, "autonomous");
});

test("a profile snapshot round-trips hooks, tools and permissions", () => {
  const snapshot = profileSnapshot({
    version: 1,
    id: "child:main:1",
    source: "child",
    parentId: "main",
    workspace: "/srv/project",
    identity: "child identity",
    persona: "",
    instructions: "do work",
    model: { provider: "p", name: "m", effort: "none", stream: false, reasoningControl: "" },
    translate: { enabled: false },
    tools: { mode: "none", names: [] },
    hooks: { mode: "none", entries: [], scope: "tree" },
    permissions: { autonomy: "autonomous", tools: { bash: "allow", read: "deny" } },
    preloadedSkills: ["kb-tree-core", "kb-tree-aux"],
    meta: {
      name: "worker", description: "worker profile", version: "0.2.0",
      skills: [{ id: "code", name: "Code", description: "" }],
    },
  });
  const restored = profileFromSnapshot(JSON.stringify(snapshot));
  assert.equal(restored.id, "child:main:1");
  assert.equal(restored.parentId, "main");
  assert.deepEqual(restored.hooks, { mode: "none", entries: [], scope: "tree" });
  assert.deepEqual(restored.tools, { mode: "none", names: [] });
  assert.equal(restored.translate.enabled, false);
  assert.equal(restored.permissions.autonomy, "autonomous");
  assert.deepEqual(restored.permissions.tools, { bash: "allow", read: "deny" });
  assert.equal(restored.workspace, "/srv/project");
  assert.equal(restored.meta.version, "0.2.0");
  assert.equal(restored.meta.skills[0].id, "code");
  assert.deepEqual(restored.preloadedSkills, ["kb-tree-core", "kb-tree-aux"]);
  assert.equal(restored.instructions, "do work");
});

test("profile write-back emits workspace, AgentCard metadata and tool permissions", () => {
  const files = profileWriteFiles({
    version: 1,
    id: "coder",
    source: "bot",
    parentId: null,
    workspace: "/srv/project",
    identity: "coder",
    persona: "",
    instructions: "do work",
    model: { provider: "p", name: "m", effort: "", stream: false, reasoningControl: "" },
    translate: { enabled: false },
    tools: { mode: "selected", names: ["bash"] },
    hooks: { mode: "none", entries: [], scope: "tree" },
    permissions: { autonomy: "autonomous", tools: { bash: "allow" } },
    preloadedSkills: ["kb-tree-core"],
    meta: { name: "Coder", description: "Writes code", version: "1.2.3", skills: [{ id: "code", name: "Code", description: "" }] },
  });
  assert.equal(files.config.workspace, "/srv/project");
  assert.deepEqual(files.config.preloadedSkills, ["kb-tree-core"]);
  assert.equal(files.config.version, "1.2.3");
  assert.equal(files.config.description, "Writes code");
  assert.deepEqual(files.config.permissions, { autonomy: "autonomous", tools: { bash: "allow" } });
  assert.equal(files.config.skills[0].id, "code");
});
