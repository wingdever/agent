"use strict";

// Flat RPC/UI views over the canonical profile.

import fs from "fs";
import path from "path";
import { normalizeInstructions, parseInstructions } from "./../agent-instructions/index.js";
import {
  DEFAULT_MAIN_DIR, DEFAULT_AGENTS_DIR, DEFAULT_AGENTS_ASSETS_DIR,
  DEFAULT_BASE_DIR, DEFAULT_BASE_ASSETS_DIR, DEFAULT_BINDINGS, LEGACY_MAIN_FILE,
  ID_PATTERN, MAIN_PROFILE_ID, readJson, readText, readInstructions, exists, isPlainObject, nonEmpty,
} from "./shared.js";
import { emptyProfile, normalizeProfile, loadAgentProfile, loadMainProfile } from "./normalize.js";
import { bindingOf } from "./../channel-consumer/bindings.js";

export function flatProfile(profile) {  if (!profile) return {};
  const p = profile;
  return {
    id: p.id,
    source: p.source,
    parentId: p.parentId,
    name: p.meta && p.meta.name,
    description: p.meta && p.meta.description,
    version: p.meta && p.meta.version,
    skills: p.meta && p.meta.skills,
    preloadedSkills: p.preloadedSkills || [],
    workspace: p.workspace || "",
    identity: p.identity,
    persona: p.persona,
    instructions: p.instructions,
    instructionSections: parseInstructions(p.instructions),
    provider: p.model.provider,
    model: p.model.name,
    effort: p.model.effort,
    stream: p.model.stream,
    reasoningControl: p.model.reasoningControl,
    translate: p.translate,
    web: p.config && p.config.web,
    toolsMode: p.tools.mode,
    tools: p.tools.names,
    loops: p.hooks.entries,
    hooksMode: p.hooks.mode,
    permissions: p.permissions,
    autonomy: p.permissions && p.permissions.autonomy,
    permissionTools: p.permissions && p.permissions.tools,
    prompt: p.instructions,
    config: p.config,
  };
}

/** Flatten a canonical profile for RPC/UI views. */
export function profileToFlat(profile) {
  return flatProfile(profile);
}

/**
 * Main profile in flat form (the RPC/settings view). The canonical object is
 * `loadMainProfile()`; this function keeps existing config call sites source
 * compatible while moving their source from agent/config.json to agents/main.
 */
export function mainProfile({
  mainFile = null,
  assetsFile = null,
  mainDir = DEFAULT_MAIN_DIR,
  agentsDir = DEFAULT_AGENTS_DIR,
  assetsDir = DEFAULT_AGENTS_ASSETS_DIR,
  baseDir = DEFAULT_BASE_DIR,
  baseAssetsDir = DEFAULT_BASE_ASSETS_DIR,
  legacyMainFile = LEGACY_MAIN_FILE,
} = {}) {
  if (mainFile) {
    // Legacy test/API path: a flat main file plus a flat assets fallback.
    const b = emptyProfile(null, "base");
    if (exists(assetsFile)) {
      const raw = readJson(assetsFile, {});
      const files = { config: isPlainObject(raw) ? raw : {}, toolsDeclared: false, hooksDeclared: false, instructions: readInstructions(raw, path.dirname(assetsFile)) };
      Object.assign(b, normalizeProfile({ id: null, source: "base", dir: path.dirname(assetsFile), files, base: emptyProfile(null, "base") }));
    }
    const raw = readJson(mainFile, {});
    if (!(raw && isPlainObject(raw) && Object.keys(raw).length)) {
      if (exists(assetsFile)) {
        const seeded = readJson(assetsFile, {});
        fs.mkdirSync(path.dirname(mainFile), { recursive: true });
        fs.writeFileSync(mainFile, JSON.stringify(seeded, null, 2));
      }
    }
    const finalRaw = readJson(mainFile, {});
    const files = { config: isPlainObject(finalRaw) ? finalRaw : {}, toolsDeclared: false, hooksDeclared: false, instructions: readInstructions(finalRaw, path.dirname(mainFile)) };
    return flatProfile(normalizeProfile({ id: MAIN_PROFILE_ID, source: "main", dir: path.dirname(mainFile), files, base: b }));
  }
  return flatProfile(loadMainProfile({ mainDir, agentsDir, assetsDir, baseDir, baseAssetsDir, legacyMainFile }));
}

/** Main profile for call sites that need the canonical shape. */
export function mainProfileObject(opts = {}) {
  return loadMainProfile(opts);
}

// Resolve which agent profile handles a channel instance. Bindings live in
// user/channel-bindings.json; instance config and credentials live in
// channel-service and are not read here. A manual-mode instance does not run
// turns, so it resolves to the main profile as a safe default.
export function profileFor(instanceId, {
  bindingsFile = DEFAULT_BINDINGS,
  ...opts
} = {}) {
  const bindings = readJson(bindingsFile, {});
  const { mode, agent: id } = bindingOf(instanceId, bindings);
  if (mode === "manual" || !id) return loadMainProfile(opts);
  if (!ID_PATTERN.test(String(id))) throw new TypeError(`invalid agent id "${id}" bound to channel "${instanceId}"`);
  return loadAgentProfile(id, opts);
}

/** Fields that chat() accepts; never pass unknown keys into core. */
export function chatOptions(profile) {
  if (!profile) return {};
  const canonical = profile.version === 1 && profile.model && profile.tools
    ? profile
    : normalizeProfile({ id: profile.id || null, source: profile.source || (profile.id ? "bot" : "main"), config: profile.config || profile, files: { config: profile.config || profile, toolsDeclared: false, hooksDeclared: false, instructions: typeof profile.instructions === "string" ? profile.instructions : null }, base: emptyProfile(null, "base") });
  const options = {};
  if (nonEmpty(canonical.identity)) options.identity = canonical.identity;
  if (typeof canonical.persona === "string") options.persona = canonical.persona;
  const instructions = normalizeInstructions(canonical.instructions || "");
  if (instructions) options.instructions = instructions;
  if (canonical.model.provider) options.provider = canonical.model.provider;
  if (canonical.model.name) options.model = canonical.model.name;
  if (canonical.model.effort) options.effort = canonical.model.effort;
  if (canonical.model.stream !== undefined) options.stream = canonical.model.stream;
  if (canonical.translate && canonical.translate.enabled === true) options.translate = canonical.translate;
  if (canonical.tools.mode === "none") options.toolNames = [];
  else if (canonical.tools.mode === "selected") options.toolNames = canonical.tools.names.slice();
  // `all` deliberately omits toolNames: the runtime picks the default-visible set.
  // Hooks stay on the profile object (`profile.loops`) so this compatibility
  // adapter does not pre-empt the unified hooks path.
  return options;
}
