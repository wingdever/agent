"use strict";

// Merge agent-owned fields with user-owned credentials, and derive write-back files.

import {
  DEFAULT_SETTINGS, DEFAULT_MAIN_DIR, DEFAULT_AGENTS_DIR, DEFAULT_AGENTS_ASSETS_DIR,
  DEFAULT_BASE_DIR, DEFAULT_BASE_ASSETS_DIR, CREDENTIAL_KEYS, readJson, isPlainObject,
} from "./shared.js";
import { mainProfile } from "./view.js";
import { profileSnapshot } from "./snapshot.js";

function mergeAgentValue(profileValue, settingsValue) {
  if (isPlainObject(profileValue) || isPlainObject(settingsValue)) {
    const merged = Object.assign({}, isPlainObject(profileValue) ? profileValue : {});
    if (isPlainObject(settingsValue)) {
      for (const [k, v] of Object.entries(settingsValue)) {
        if (CREDENTIAL_KEYS.has(k)) merged[k] = v;
        else if (merged[k] === undefined) merged[k] = v;
        else merged[k] = mergeAgentValue(merged[k], v);
      }
    }
    return merged;
  }
  return profileValue !== undefined ? profileValue : settingsValue;
}

function mergeAgentField(_key, profileValue, settingsValue) {
  return mergeAgentValue(profileValue, settingsValue);
}

const EXTRACTED = ["identity", "persona", "instructions", "provider", "model", "effort", "stream", "reasoningControl", "translate", "web"];

/**
 * Merged view of the main profile and user settings. Agent-owned fields come
 * from the profile; credentials stay in settings.json and are never written back.
 */
export function effectiveSettings({
  settingsFile = DEFAULT_SETTINGS,
  mainFile = null,
  assetsFile = null,
  mainDir = DEFAULT_MAIN_DIR,
  agentsDir = DEFAULT_AGENTS_DIR,
  assetsDir = DEFAULT_AGENTS_ASSETS_DIR,
  baseDir = DEFAULT_BASE_DIR,
  baseAssetsDir = DEFAULT_BASE_ASSETS_DIR,
} = {}) {
  const settings = readJson(settingsFile, {});
  const main = mainProfile({ mainFile, assetsFile, mainDir, agentsDir, assetsDir, baseDir, baseAssetsDir });
  const merged = Object.assign({}, settings);
  for (const key of EXTRACTED) {
    const value = mergeAgentField(key, main[key], settings[key]);
    if (value !== undefined && value !== null && value !== "") merged[key] = value;
    else delete merged[key];
  }
  return merged;
}

export function profileWriteFiles(profile) {
  const p = profileSnapshot(profile) || {};
  return {
    config: Object.assign({}, p.model ? {
      identity: p.identity,
      persona: p.persona,
      provider: p.model.provider || undefined,
      model: p.model.name || undefined,
      effort: p.model.effort || undefined,
      stream: p.model.stream,
      reasoningControl: p.model.reasoningControl || undefined,
      translate: p.translate,
      toolsMode: p.tools && p.tools.mode,
      workspace: p.workspace || undefined,
      name: p.meta && p.meta.name,
      description: p.meta && p.meta.description,
      version: p.meta && p.meta.version || undefined,
      skills: p.meta && p.meta.skills && p.meta.skills.length ? p.meta.skills : undefined,
      preloadedSkills: p.preloadedSkills && p.preloadedSkills.length ? p.preloadedSkills : undefined,
      permissions: p.permissions ? {
        autonomy: p.permissions.autonomy || "default",
        tools: p.permissions.tools || {},
      } : undefined,
    } : {}),
    instructions: p.instructions || "",
    tools: (p.tools && p.tools.names) || [],
    loops: (p.hooks && p.hooks.entries) || [],
  };
}