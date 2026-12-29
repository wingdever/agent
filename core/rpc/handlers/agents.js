"use strict";

// Agent profile commands. Profiles are configuration, not runtime instances.
// The main profile is an ordinary profile with id "main" under agents/main/.
// Optional profiles live under agents/<id>/. The generic base is agent/ and is
// not listed as an agent. Both agents/ and agent/ are git-ignored local config.

import fs from "fs";
import path from "path";
import { PROJECT_ROOT } from "./../../../lib/paths/index.js";
import { boundTo } from "./../../../lib/channel-consumer/bindings.js";
import {
  MAIN_PROFILE_ID,
  TOOL_MODES,
  loadAgentProfile,
  loadMainProfile,
  profileToFlat,
  resolveToolsMode,
} from "./../../../lib/agent-profile/index.js";
import { parseInstructions } from "./../../../lib/agent-instructions/index.js";
import { loadNodes, loopsConfig } from "./../../loops/index.js";

const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const EFFORTS = new Set(["low", "medium", "high"]);
const FIELDS = [
  "name", "description", "identity", "persona", "instructions", "provider", "model", "effort",
  "stream", "reasoningControl", "translate", "toolsMode", "tools",
  "workspace", "workspaceInstructions", "preloadedSkills",
];
const PROFILE_FILES = ["instructions.md", "prompt", "tools.json", "loops.json"];

const byId = {
  type: "object",
  properties: { id: { type: "string" } },
  additionalProperties: false,
};
const payloadObject = {
  type: "object",
  properties: {
    payload: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        identity: { type: "string" },
        persona: { type: "string" },
        instructions: { type: "string" },
        provider: { type: "string" },
        model: { type: "string" },
        effort: { type: "string" },
        stream: { type: "boolean" },
        reasoningControl: { type: "string" },
        translate: { type: "object" },
        toolsMode: { type: "string", enum: ["none", "selected", "all"] },
        tools: { type: "array", items: { type: "string" } },
        workspace: { type: "string" },
        workspaceInstructions: { type: "boolean" },
        preloadedSkills: { type: "array", items: { type: "string" } },
        prompt: { type: "string" },
        loops: { type: "array" },
      },
      additionalProperties: false,
    },
  },
  required: ["payload"],
  additionalProperties: false,
};
const noParams = { type: "object", properties: {}, additionalProperties: false };

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return fallback; }
}

function readConfig(file) {
  const parsed = readJson(file, {});
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
}

function profileFile(dir, id) {
  return path.join(dir, id, "config.json");
}

function validate(id, config) {
  const issues = [];
  if (id && !ID_PATTERN.test(id)) issues.push("id must be lower-case letters, digits and hyphens, starting with a letter");
  if (id && id !== MAIN_PROFILE_ID && (!config.name || typeof config.name !== "string")) issues.push("name is required for an optional agent");
  if (config.name != null && typeof config.name !== "string") issues.push("name must be a string");
  if (config.description != null && typeof config.description !== "string") issues.push("description must be a string");
  if (config.identity != null && typeof config.identity !== "string") issues.push("identity must be a string");
  if (config.persona != null && typeof config.persona !== "string") issues.push("persona must be a string");
  if (config.instructions != null && typeof config.instructions !== "string") issues.push("instructions must be a string");
  if (config.provider != null && typeof config.provider !== "string") issues.push("provider must be a string");
  if (config.model != null && typeof config.model !== "string") issues.push("model must be a string");
  if (config.stream != null && typeof config.stream !== "boolean") issues.push("stream must be a boolean");
  if (config.effort != null && config.effort !== "" && !EFFORTS.has(config.effort)) issues.push("effort must be low, medium or high");
  if (config.toolsMode != null && !TOOL_MODES.has(config.toolsMode)) {
    issues.push("toolsMode must be none, selected or all");
  }
  if (config.tools != null && (!Array.isArray(config.tools) || config.tools.some((name) => typeof name !== "string"))) {
    issues.push("tools must be an array of tool names");
  }
  if (config.translate != null && (typeof config.translate !== "object" || Array.isArray(config.translate))) {
    issues.push("translate must be an object");
  }
  if (config.workspace != null && typeof config.workspace !== "string") {
    issues.push("workspace must be a string");
  }
  if (config.workspaceInstructions != null && typeof config.workspaceInstructions !== "boolean") {
    issues.push("workspaceInstructions must be a boolean");
  }
  if (config.preloadedSkills != null && (!Array.isArray(config.preloadedSkills) || config.preloadedSkills.some((name) => typeof name !== "string"))) {
    issues.push("preloadedSkills must be an array of skill names");
  }
  return issues;
}

function pick(config) {
  const out = {};
  FIELDS.forEach((field) => { if (config[field] !== undefined) out[field] = config[field]; });
  return out;
}

function readText(file) {
  try { return fs.readFileSync(file, "utf8").trim(); } catch (_) { return ""; }
}

function writeProfileAtomically(dir, { stored, files, instructionsName }) {
  const parent = path.dirname(dir);
  const base = path.basename(dir);
  const suffix = process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  const tmp = path.join(parent, ".profile-tmp-" + base + "-" + suffix);
  const backup = path.join(parent, ".profile-bak-" + base + "-" + suffix);
  fs.mkdirSync(parent, { recursive: true });
  try {
    fs.mkdirSync(tmp, { recursive: true });
    // Preserve files the profile writer does not own (for example an old
    // prompt file or local attachments) while replacing the four managed files.
    if (fs.existsSync(dir)) fs.cpSync(dir, tmp, { recursive: true });
    fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify(stored, null, 2));
    fs.writeFileSync(path.join(tmp, instructionsName), files.instructions);
    fs.writeFileSync(path.join(tmp, "tools.json"), JSON.stringify(files.tools, null, 2));
    fs.writeFileSync(path.join(tmp, "loops.json"), JSON.stringify(files.loops, null, 2));

    if (fs.existsSync(dir)) {
      fs.renameSync(dir, backup);
      try {
        fs.renameSync(tmp, dir);
      } catch (error) {
        // Put the old profile back if the swap failed. If this restore also
        // fails, the backup stays beside the target for manual recovery.
        if (!fs.existsSync(dir)) fs.renameSync(backup, dir);
        throw error;
      }
      try { fs.rmSync(backup, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    } else {
      fs.renameSync(tmp, dir);
    }
  } catch (error) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    throw error;
  }
}

function readProfileFiles(dir) {
  const tools = readJson(path.join(dir, "tools.json"), []);
  const loops = readJson(path.join(dir, "loops.json"), []);
  const instructionsFile = path.join(dir, "instructions.md");
  const fileInstructions = fs.existsSync(instructionsFile)
    ? readText(instructionsFile)
    : readText(path.join(dir, "prompt"));
  return {
    tools: Array.isArray(tools) ? tools : [],
    loops: Array.isArray(loops) ? loops : [],
    instructions: fileInstructions,
    prompt: fileInstructions,
  };
}

function detail(profile) {
  const flat = profileToFlat(profile);
  const out = Object.assign({}, flat);
  delete out.config;
  delete out.source;
  delete out.parentId;
  out.id = flat.id || MAIN_PROFILE_ID;
  out.instructionSections = parseInstructions(flat.instructions);
  out.tools = Array.isArray(flat.tools) ? flat.tools : [];
  out.loops = Array.isArray(flat.loops) ? flat.loops : [];
  return out;
}

function validateFiles(payload) {
  const issues = [];
  if (payload.prompt != null && typeof payload.prompt !== "string") issues.push("prompt must be a string");
  if (payload.instructions != null && typeof payload.instructions !== "string") issues.push("instructions must be a string");
  const tools = payload.tools != null ? payload.tools : [];
  if (!Array.isArray(tools) || tools.some((name) => typeof name !== "string")) {
    issues.push("tools must be an array of tool names");
  }
  const loops = payload.loops != null ? payload.loops : [];
  if (!Array.isArray(loops)) {
    issues.push("loops must be an array of hooks");
  } else {
    const nodes = [...loadNodes().values()];
    const coreNodeIds = nodes.filter((node) => node.type !== "builtin").map((node) => node.id);
    const allNodeIds = nodes.map((node) => node.id);
    loopsConfig.validateHooks(loops, coreNodeIds, allNodeIds);
  }
  if (issues.length) throw new Error("invalid agent: " + issues.join("; "));
  const instructions = typeof payload.instructions === "string"
    ? payload.instructions
    : (typeof payload.prompt === "string" ? payload.prompt : "");
  return { instructions, prompt: instructions, tools, loops };
}

export default function defineAgentCommands(
  rpc,
  {
    mainDir = path.join(PROJECT_ROOT, "agents", "main"),
    agentsDir = path.join(PROJECT_ROOT, "agents"),
    assetsDir = path.join(PROJECT_ROOT, "assets", "agents"),
    baseDir = path.join(PROJECT_ROOT, "agent"),
    baseAssetsDir = path.join(PROJECT_ROOT, "assets", "agent"),
    bindingsFile = path.join(PROJECT_ROOT, "user", "channel-bindings.json"),
  } = {}
) {
  const dirOf = (id) => path.join(agentsDir, id);

  function main() {
    return detail(loadMainProfile({ mainDir, agentsDir, assetsDir, baseDir, baseAssetsDir }));
  }

  function others() {
    let names = [];
    try {
      names = fs.readdirSync(agentsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .filter((name) => ID_PATTERN.test(name) && name !== MAIN_PROFILE_ID && fs.existsSync(profileFile(agentsDir, name)));
    } catch (_) {
      return [];
    }
    return names.map((id) => detail(loadAgentProfile(id, { agentsDir, assetsDir, baseDir, baseAssetsDir })));
  }

  function boundChannels(id) {
    try {
      const parsed = JSON.parse(fs.readFileSync(bindingsFile, "utf8"));
      return boundTo(id, parsed);
    } catch (_) {
      return [];
    }
  }

  rpc.define({
    name: "agent.list",
    params: noParams,
    handler: () => ({ main: main(), agents: others() }),
  });

  rpc.define({
    name: "agent.get",
    params: byId,
    handler: (core, value) => {
      const id = value.id || "";
      if (!id || id === MAIN_PROFILE_ID) return main();
      if (!ID_PATTERN.test(id)) throw new Error(`invalid agent id "${id}"`);
      const dir = dirOf(id);
      return fs.existsSync(dir)
        ? detail(loadAgentProfile(id, { agentsDir, assetsDir, baseDir, baseAssetsDir }))
        : null;
    },
  });

  rpc.define({
    name: "agent.upsert",
    params: payloadObject,
    handler: (core, value) => {
      const payload = value.payload || {};
      const id = payload.id || MAIN_PROFILE_ID;
      const config = pick(payload);
      const issues = validate(id === MAIN_PROFILE_ID ? "" : id, payload);
      if (issues.length) throw new Error("invalid agent: " + issues.join("; "));

      // Validate all files before any write: a bad hook must not leave a
      // half-updated profile.
      const currentDir = id === MAIN_PROFILE_ID ? mainDir : dirOf(id);
      const current = readProfileFiles(currentDir);
      const files = validateFiles({
        instructions: payload.instructions !== undefined
          ? payload.instructions
          : (current.instructions || undefined),
        prompt: payload.prompt !== undefined ? payload.prompt : current.prompt,
        tools: payload.tools !== undefined ? payload.tools : current.tools,
        loops: payload.loops !== undefined ? payload.loops : current.loops,
      });

      // tools.json/instructions.md/loops.json are authoritative for every
      // profile, main included. config.json keeps only scalar route/auth fields.
      const existing = readConfig(path.join(currentDir, "config.json"));
      const stored = Object.assign({}, existing, config);
      delete stored.tools;
      delete stored.instructions;
      delete stored.prompt;
      delete stored.loops;
      stored.toolsMode = resolveToolsMode(
        stored.toolsMode,
        files.tools,
        id === MAIN_PROFILE_ID ? "all" : "none"
      );
      if (id === MAIN_PROFILE_ID && !stored.name) stored.name = "主智能";

      const instructionsName = payload.instructions !== undefined || !fs.existsSync(path.join(currentDir, "prompt"))
        ? "instructions.md"
        : "prompt";
      // Four files are one profile. Write them in a sibling temp directory and
      // swap the directory, so a crash cannot leave config and tools disagreeing.
      writeProfileAtomically(currentDir, { stored, files, instructionsName });

      return Object.assign({ id, toolsMode: stored.toolsMode }, stored, files);
    },
  });

  rpc.define({
    name: "agent.delete",
    params: byId,
    handler: (core, value) => {
      const id = value.id || "";
      if (!id || id === MAIN_PROFILE_ID) throw new Error("the main agent cannot be deleted");
      if (!ID_PATTERN.test(id)) throw new Error(`invalid agent id "${id}"`);
      const usedBy = boundChannels(id);
      if (usedBy.length) throw new Error(`cannot delete agent "${id}": bound to channel ${usedBy.join(", ")}`);
      const file = profileFile(agentsDir, id);
      if (!fs.existsSync(file)) throw new Error(`unknown agent "${id}"`);
      const dir = dirOf(id);
      fs.unlinkSync(file);
      for (const name of PROFILE_FILES) {
        const extra = path.join(dir, name);
        if (fs.existsSync(extra)) fs.unlinkSync(extra);
      }
      try { fs.rmdirSync(dir); } catch (_) { /* keep a directory holding other files */ }
      return { deleted: true };
    },
  });
}
