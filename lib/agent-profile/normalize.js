"use strict";

// Normalize concrete profile directories onto the base profile.

import path from "path";
import { normalizeInstructions, parseInstructions } from "./../agent-instructions/index.js";
import { isSkillName } from "./../skill-policy/index.js";
import {
  DEFAULT_BASE_DIR, DEFAULT_BASE_ASSETS_DIR, DEFAULT_MAIN_DIR, DEFAULT_AGENTS_DIR,
  DEFAULT_AGENTS_ASSETS_DIR, LEGACY_MAIN_FILE, ID_PATTERN, MAIN_PROFILE_ID, TOOL_MODES,
  readJson, exists, isPlainObject, clone, nonEmpty, materializeDir, readInstructions, readProfileFiles,
} from "./shared.js";

export function resolveToolsMode(value, tools, fallback, { toolsDeclared = false } = {}) {
  const mode = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (TOOL_MODES.has(mode)) return mode;
  const list = Array.isArray(tools) ? tools : [];
  if (list.length) return "selected";
  if (toolsDeclared) return "none";
  return TOOL_MODES.has(fallback) ? fallback : "none";
}

const AUTONOMY_MODES = new Set(["default", "autonomous", "supervised"]);
const PERMISSION_LEVELS = new Set(["allow", "ask", "deny"]);

function stringList(value) {
  return Array.isArray(value)
    ? value.filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean)
    : [];
}

/** Skills injected into the system prompt at session start, in order, once. */
export function normalizePreloadedSkills(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const name = item.trim();
    if (!isSkillName(name) || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** AgentCard skills are profile-owned metadata; keep the A2A-visible fields. */
export function normalizeSkillList(value) {
  if (!Array.isArray(value)) return [];
  const skills = [];
  for (const raw of value) {
    if (!isPlainObject(raw)) continue;
    const id = nonEmpty(raw.id) ? raw.id.trim() : "";
    if (!id) continue;
    skills.push({
      id,
      name: nonEmpty(raw.name) ? raw.name.trim() : id,
      description: typeof raw.description === "string" ? raw.description : "",
      tags: stringList(raw.tags),
      examples: stringList(raw.examples),
      inputModes: stringList(raw.inputModes),
      outputModes: stringList(raw.outputModes),
    });
  }
  return skills;
}

/**
 * Per-tool permissions accept both shapes already used in this tree:
 * an object map (`{ "bash": "allow" }`) or the global array form
 * (`[{ "name": "bash", "permission": "allow" }]`). An invalid level becomes
 * `ask`, so a malformed profile can never widen access; the caller's global
 * default still applies for tools the profile does not name.
 */
export function normalizeToolPermissions(value) {
  const tools = {};
  const add = (name, level) => {
    if (!nonEmpty(name)) return;
    tools[name.trim()] = PERMISSION_LEVELS.has(level) ? level : "ask";
  };
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (isPlainObject(entry)) add(entry.name, entry.permission);
    }
  } else if (isPlainObject(value)) {
    for (const [name, level] of Object.entries(value)) add(name, level);
  }
  return tools;
}

function requestedVersion(cfg, b) {
  const meta = isPlainObject(cfg.meta) ? cfg.meta : {};
  if (nonEmpty(meta.version)) return meta.version.trim();
  // `version: 1` is the profile schema version, not AgentCard metadata.
  if (typeof cfg.version === "string" && cfg.version.trim()) return cfg.version.trim();
  return b.meta && b.meta.version ? b.meta.version : "";
}

function requestedSkills(cfg, b) {
  const meta = isPlainObject(cfg.meta) ? cfg.meta : {};
  if (Array.isArray(meta.skills)) return normalizeSkillList(meta.skills);
  if (Array.isArray(cfg.skills)) return normalizeSkillList(cfg.skills);
  return clone((b.meta && b.meta.skills) || []);
}

export function emptyProfile(id = null, source = "base") {
  return {
    version: 1,
    id,
    source,
    parentId: null,
    workspace: "",
    identity: "",
    persona: "",
    instructions: "",
    model: { provider: "", name: "", effort: "", stream: undefined, reasoningControl: "" },
    translate: { enabled: false },
    tools: { mode: "none", names: [] },
    hooks: { mode: "none", entries: [], scope: "tree" },
    permissions: { autonomy: "default", tools: {} },
    workspaceInstructions: true,
    preloadedSkills: [],
    meta: { name: id || "", description: "", version: "", skills: [] },
  };
}

/**
 * Merge one concrete directory onto a base profile.
 *
 * `config` fields are scalar overlays. `tools.json` / `loops.json` are whole
 * file overlays: their existence is the declaration, so an empty file is an
 * explicit empty set, not "inherit".
 */
export function normalizeProfile({ id = null, source = "bot", parentId = null, dir, base = null, config, files } = {}) {
  const b = base || emptyProfile(null, "base");
  const f = files || (dir ? readProfileFiles(dir) : { config: config || {}, toolsDeclared: false, hooksDeclared: false, instructions: null });
  const cfg = isPlainObject(config) ? config : f.config;

  const identity = nonEmpty(cfg.identity) ? cfg.identity.trim() : (nonEmpty(b.identity) ? b.identity : "");
  const persona = typeof cfg.persona === "string" ? cfg.persona : b.persona;
  const instructions = f.instructions != null
    ? normalizeInstructions(f.instructions)
    : (typeof cfg.instructions === "string" ? normalizeInstructions(cfg.instructions) : b.instructions);

  const toolsNames = Array.isArray(f.tools)
    ? f.tools
    : (Array.isArray(cfg.tools) ? cfg.tools : b.tools.names.slice());
  const fallbackMode = source === "main" && toolsNames.length === 0
    ? "all"
    : (source === "child" ? b.tools.mode : "none");
  const toolsMode = resolveToolsMode(cfg.toolsMode, toolsNames, b.tools.mode && source !== "main" ? b.tools.mode : fallbackMode, {
    toolsDeclared: f.toolsDeclared || f.tools !== undefined,
  });

  const requestedHooksMode = typeof cfg.hooksMode === "string" ? cfg.hooksMode : "";
  const hooksMode = ["none", "replace", "inherit"].includes(requestedHooksMode)
    ? requestedHooksMode
    : (f.hooksDeclared ? "replace" : "inherit");
  const hooksEntries = hooksMode === "none"
    ? []
    : (Array.isArray(f.hooks) ? f.hooks : (Array.isArray(b.hooks.entries) ? b.hooks.entries : []));

  const provider = nonEmpty(cfg.provider) ? cfg.provider.trim() : (b.model.provider || "");
  const modelName = nonEmpty(cfg.model) ? cfg.model.trim() : (b.model.name || "");
  const effort = typeof cfg.effort === "string" ? cfg.effort : (b.model.effort || "");
  const stream = typeof cfg.stream === "boolean" ? cfg.stream : b.model.stream;
  const reasoningControl = typeof cfg.reasoningControl === "string"
    ? cfg.reasoningControl
    : (b.model.reasoningControl || "");
  const translate = isPlainObject(cfg.translate)
    ? clone(cfg.translate)
    : clone(b.translate);

  const meta = isPlainObject(cfg.meta) ? cfg.meta : {};
  const requestedName = nonEmpty(meta.name) ? meta.name : cfg.name;
  const name = nonEmpty(requestedName) ? requestedName.trim() : (b.meta.name || id || "");
  const requestedDescription = typeof meta.description === "string" ? meta.description : cfg.description;
  const description = typeof requestedDescription === "string"
    ? requestedDescription
    : (b.meta.description || "");
  // Default only. The actual workspace is an instance/session creation
  // parameter; an empty profile value falls back to PROJECT_ROOT at creation.
  const workspace = nonEmpty(cfg.workspace) ? cfg.workspace.trim() : (b.workspace || "");
  const version = requestedVersion(cfg, b);
  const skills = requestedSkills(cfg, b);
  const preloadedSkills = cfg.preloadedSkills !== undefined
    ? normalizePreloadedSkills(cfg.preloadedSkills)
    : normalizePreloadedSkills(b.preloadedSkills);

  const permissionsCfg = isPlainObject(cfg.permissions) ? cfg.permissions : {};
  const requestedAutonomy = typeof permissionsCfg.autonomy === "string" ? permissionsCfg.autonomy : cfg.autonomy;
  const autonomy = AUTONOMY_MODES.has(requestedAutonomy)
    ? requestedAutonomy
    : (b.permissions && b.permissions.autonomy ? b.permissions.autonomy : "default");
  const toolPermissions = Object.assign(
    {},
    normalizeToolPermissions(b.permissions && b.permissions.tools),
    normalizeToolPermissions(permissionsCfg.tools !== undefined ? permissionsCfg.tools : cfg.permissionTools),
  );

  return {
    version: 1,
    id,
    source,
    parentId,
    workspace,
    identity,
    persona,
    instructions,
    model: { provider, name: modelName, effort, stream, reasoningControl },
    translate,
    tools: { mode: toolsMode, names: toolsNames },
    toolsMode,
    toolNames: toolsNames.slice(),
    toolsDeclared: f.toolsDeclared || f.tools !== undefined,
    hooks: { mode: hooksMode, entries: hooksEntries, scope: "tree" },
    loops: hooksEntries.slice(),
    permissions: { autonomy, tools: toolPermissions },
    workspaceInstructions: cfg.workspaceInstructions !== false && b.workspaceInstructions !== false,
    preloadedSkills,
    meta: { name, description, version, skills },
    config: clone(cfg),
    // Compatibility aliases used by RPC/UI; the canonical fields above stay
    // authoritative for any new code.
    prompt: instructions,
    instructionSections: parseInstructions(instructions),
  };
}

export function loadBaseProfile({ baseDir = DEFAULT_BASE_DIR, baseAssetsDir = DEFAULT_BASE_ASSETS_DIR } = {}) {
  materializeDir(baseDir, baseAssetsDir);
  const files = readProfileFiles(baseDir);
  const base = normalizeProfile({ id: null, source: "base", dir: baseDir, files, base: emptyProfile(null, "base") });
  // A base with no identity is still readable; the deployment/migration layer
  // decides whether to materialize one. No hidden identity constant lives here.
  return base;
}

export function profileDirFor(id, agentsDir) {
  return path.join(agentsDir, id);
}

export function assetsDirFor(id, assetsDir) {
  return path.join(assetsDir, id);
}

/**
 * Load `agents/<id>/` (or `agents/main/`) as a concrete profile. Missing fields
 * and files inherit `agent/`. A missing directory falls back to the base, not
 * to a hidden "all tools" default.
 */
export function loadAgentProfile(name, {
  agentsDir = DEFAULT_AGENTS_DIR,
  assetsDir = DEFAULT_AGENTS_ASSETS_DIR,
  baseDir = DEFAULT_BASE_DIR,
  baseAssetsDir = DEFAULT_BASE_ASSETS_DIR,
  base = null,
} = {}) {
  const id = String(name || "");
  if (!ID_PATTERN.test(id)) throw new TypeError(`invalid agent name "${id}"`);
  const dir = profileDirFor(id, agentsDir);
  const template = assetsDirFor(id, assetsDir);
  if (!exists(path.join(dir, "config.json")) && exists(template)) materializeDir(dir, template);

  const b = base || loadBaseProfile({ baseDir, baseAssetsDir });
  const files = readProfileFiles(dir);
  const source = id === MAIN_PROFILE_ID ? "main" : "bot";
  return normalizeProfile({ id, source, dir, files, base: b });
}

export function loadMainProfile({
  mainDir = DEFAULT_MAIN_DIR,
  agentsDir = DEFAULT_AGENTS_DIR,
  assetsDir = DEFAULT_AGENTS_ASSETS_DIR,
  baseDir = DEFAULT_BASE_DIR,
  baseAssetsDir = DEFAULT_BASE_ASSETS_DIR,
  legacyMainFile = LEGACY_MAIN_FILE,
  base = null,
} = {}) {
  const b = base || loadBaseProfile({ baseDir, baseAssetsDir });
  const dir = mainDir;
  if (!exists(path.join(dir, "config.json")) && exists(path.join(assetsDir, MAIN_PROFILE_ID))) {
    materializeDir(dir, path.join(assetsDir, MAIN_PROFILE_ID));
  }
  if (!exists(path.join(dir, "config.json"))) {
    // Migration compatibility: an old checkout may still have the main profile
    // in agent/config.json. Read it once; the caller can materialize agents/main.
    if (exists(legacyMainFile)) {
      const raw = readJson(legacyMainFile, {});
      const files = { config: isPlainObject(raw) ? raw : {}, toolsDeclared: false, hooksDeclared: false, instructions: readInstructions(raw, baseDir) };
      return normalizeProfile({ id: MAIN_PROFILE_ID, source: "legacy", dir: baseDir, files, base: b });
    }
    return normalizeProfile({ id: MAIN_PROFILE_ID, source: "main", dir, files: readProfileFiles(dir), base: b });
  }
  return normalizeProfile({ id: MAIN_PROFILE_ID, source: "main", dir, files: readProfileFiles(dir), base: b });
}