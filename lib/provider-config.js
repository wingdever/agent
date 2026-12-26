"use strict";

// Provider configuration files: shared by core/config (the single source of
// user configuration) and the providers/ discovery scripts. Provider adapters
// are leaves, so the file paths and raw read/write surface live in lib/ rather
// than inside core.

import fs from "fs";
import path from "path";
import { PROJECT_ROOT } from "./paths/index.js";

const USER_DIR = path.join(PROJECT_ROOT, "user");
const PROVIDERS_FILE = path.join(USER_DIR, "providers.json");
const ASR_PROVIDERS_FILE = path.join(USER_DIR, "asr-providers.json");
const T9N_PROVIDERS_FILE = path.join(USER_DIR, "t9n-providers.json");

// Provider config is split by purpose: llm (providers.json, kept for the
// existing model-discovery scripts and user data), asr, and t9n. The type
// argument selects the file; unknown types fall back to llm.
const PROVIDER_FILES = {
  llm: PROVIDERS_FILE,
  asr: ASR_PROVIDERS_FILE,
  t9n: T9N_PROVIDERS_FILE,
};

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function writeJSON(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  return data;
}

function normalizeModel(m) {
  const name = typeof m === "string" ? m : (m && m.name);
  const model = { name, fee: (m && m.fee) || "unknown", enabled: m && m.enabled === true };
  if (m && m.context_window != null && Number.isFinite(Number(m.context_window))) {
    model.context_window = Number(m.context_window);
  }
  if (m && m.effort && Array.isArray(m.effort.supported_levels)) {
    model.effort = {
      supported_levels: m.effort.supported_levels.slice(),
      default_level: m.effort.default_level || null,
    };
  }
  return model;
}

function normalizeProvider(p) {
  const out = {
    name: p.name,
    base_url: p.base_url || null,
    api_key: p.api_key || null,
    description: p.description || null,
  };
  if (p.reasoning_param) out.reasoning_param = p.reasoning_param;
  out.models = (Array.isArray(p.models) ? p.models : []).map(normalizeModel);
  return out;
}

function providersFile(type) {
  return PROVIDER_FILES[type] || PROVIDERS_FILE;
}

function readProviders(type = "llm") {
  const raw = readJSON(providersFile(type), []);
  if (!Array.isArray(raw)) return [];
  if (type === "llm") return raw.map(normalizeProvider);
  // asr/t9n providers use snake_case fields (name/base_url/api_key/model) and
  // are returned as-is; only basic shape is enforced.
  return raw.filter((p) => p && typeof p === "object" && typeof p.name === "string");
}

function writeProviders(list, type = "llm") {
  return writeJSON(providersFile(type), Array.isArray(list) ? list : []);
}

function findProvider(name) {
  if (!name) return null;
  return readProviders().find((p) => p.name === name) || null;
}

const __exports = {
  USER_DIR,
  PROVIDERS_FILE,
  ASR_PROVIDERS_FILE,
  T9N_PROVIDERS_FILE,
  readProviders,
  writeProviders,
  findProvider,
};
export {
  USER_DIR,
  PROVIDERS_FILE,
  ASR_PROVIDERS_FILE,
  T9N_PROVIDERS_FILE,
  readProviders,
  writeProviders,
  findProvider,
};
export default __exports;
