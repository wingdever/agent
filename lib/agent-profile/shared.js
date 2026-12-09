"use strict";

// Shared paths, readers and small value helpers for the Agent Profile modules.

import fs from "fs";
import path from "path";
import { PROJECT_ROOT } from "./../paths/index.js";
import { normalizeInstructions } from "./../agent-instructions/index.js";

export const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
export const MAIN_PROFILE_ID = "main";
export const TOOL_MODES = new Set(["none", "selected", "all"]);
export const PROFILE_SOURCES = new Set(["base", "main", "bot", "child", "external", "legacy"]);

export const DEFAULT_BASE_DIR = path.join(PROJECT_ROOT, "agent");
export const DEFAULT_BASE_ASSETS_DIR = path.join(PROJECT_ROOT, "assets", "agent");
export const DEFAULT_MAIN_DIR = path.join(PROJECT_ROOT, "agents", "main");
export const DEFAULT_AGENTS_DIR = path.join(PROJECT_ROOT, "agents");
export const DEFAULT_AGENTS_ASSETS_DIR = path.join(PROJECT_ROOT, "assets", "agents");
export const DEFAULT_SETTINGS = path.join(PROJECT_ROOT, "user", "settings.json");
// Channel -> agent profile bindings. Instance config now lives in channel-service.
export const DEFAULT_BINDINGS = path.join(PROJECT_ROOT, "user", "channel-bindings.json");
export const LEGACY_MAIN_FILE = path.join(DEFAULT_BASE_DIR, "config.json");
export const PROFILE_FILES = ["config.json", "instructions.md", "prompt", "tools.json", "loops.json"];

export const CREDENTIAL_KEYS = new Set(["tavilyApiKey", "apiKey"]);

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return fallback; }
}

export function readText(file) {
  try { return fs.readFileSync(file, "utf8").trim(); } catch (_) { return null; }
}

export function exists(file) {
  try { return fs.existsSync(file); } catch (_) { return false; }
}

export function isPlainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

export function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function materializeDir(dir, templateDir) {
  if (exists(path.join(dir, "config.json")) || !exists(templateDir)) return;
  fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(templateDir)) {
    const source = path.join(templateDir, file);
    if (fs.statSync(source).isFile()) fs.copyFileSync(source, path.join(dir, file));
  }
}

export function readInstructions(config, dir) {
  if (config && typeof config.instructions === "string") {
    return normalizeInstructions(config.instructions);
  }
  const instructionsFile = path.join(dir, "instructions.md");
  if (exists(instructionsFile)) return normalizeInstructions(readText(instructionsFile) || "");
  const legacy = readText(path.join(dir, "prompt"));
  return legacy == null ? null : normalizeInstructions(legacy);
}

export function readProfileFiles(dir) {
  const configRaw = readJson(path.join(dir, "config.json"), {});
  const config = isPlainObject(configRaw) ? configRaw : {};
  const toolsDeclared = exists(path.join(dir, "tools.json"));
  const toolsRaw = toolsDeclared ? readJson(path.join(dir, "tools.json"), []) : undefined;
  const hooksDeclared = exists(path.join(dir, "loops.json"));
  const hooksRaw = hooksDeclared ? readJson(path.join(dir, "loops.json"), []) : undefined;
  return {
    config,
    toolsDeclared,
    tools: Array.isArray(toolsRaw) ? toolsRaw : undefined,
    hooksDeclared,
    hooks: Array.isArray(hooksRaw) ? hooksRaw : undefined,
    instructions: readInstructions(config, dir),
  };
}