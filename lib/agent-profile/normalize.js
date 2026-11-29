"use strict";

// Normalize concrete profile directories onto the base profile.

import path from "path";
import { normalizeInstructions, parseInstructions } from "./../agent-instructions/index.js";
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

export function emptyProfile(id = null, source = "base") {
  return {
    version: 1,
    id,
    source,
    parentId: null,
    identity: "",
    persona: "",
    instructions: "",
    model: { provider: "", name: "", effort: "", stream: undefined, reasoningControl: "" },
    translate: { enabled: false },
    tools: { mode: "none", names: [] },
    hooks: { mode: "none", entries: [], scope: "tree" },
    permissions: { autonomy: "default" },
    meta: { name: id || "", description: "" },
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

  const name = nonEmpty(cfg.name) ? cfg.name.trim() : (b.meta.name || id || "");
  const autonomy = ["default", "autonomous", "supervised"].includes(cfg.autonomy)
    ? cfg.autonomy
    : (b.permissions && b.permissions.autonomy ? b.permissions.autonomy : "default");

  return {
    version: 1,
    id,
    source,
    parentId,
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
    permissions: { autonomy },
    meta: { name, description: typeof cfg.description === "string" ? cfg.description : (b.meta.description || "") },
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