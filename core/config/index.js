"use strict";

// Single source of user configuration: file paths, raw readers/writers, and the
// provider/model/context-window resolvers. Every service (agent, loops, model,
// compaction, rpc) goes through this module instead of reading user/*.json on
// its own.

import fs from "fs";
import path from "path";
import compaction from "./../compaction.js";
import { effectiveSettings } from "./../../lib/agent-profile/index.js";
import {
  PROVIDERS_FILE,
  ASR_PROVIDERS_FILE,
  T9N_PROVIDERS_FILE,
  readProviders,
  writeProviders,
  findProvider,
} from "./../../lib/provider-config.js";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __pathDirname } from "node:path";
const __dirname = __pathDirname(__fileURLToPath(import.meta.url));


const USER_DIR = path.join(__dirname, "..", "..", "user");
const SETTINGS_FILE = path.join(USER_DIR, "settings.json");
const MCP_FILE = path.join(USER_DIR, "mcp.json");
const LSP_FILE = path.join(USER_DIR, "lsp.json");
const PERMISSIONS_FILE = path.join(USER_DIR, "permissions.json");
const BASH_POLICY_FILE = path.join(USER_DIR, "bash-policy.json");
const FS_POLICY_FILE = path.join(USER_DIR, "fs-policy.json");
const GOAL_FILE = path.join(USER_DIR, "goal.json");
const ROUTER_FILE = path.join(USER_DIR, "router.json");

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

function readSettings() {
  return effectiveSettings({ settingsFile: SETTINGS_FILE });
}

// writeSettings owns only the feature settings; agent fields live in the main
// profile and are never written back into settings.json.
function writeSettings(patch) {
  const next = Object.assign({}, readJSON(SETTINGS_FILE, {}), patch || {});
  return writeJSON(SETTINGS_FILE, next);
}

// ---- mcp ----

// Raw MCP server table. core/mcp validates and expands it; this module only
// owns where the file lives.
function readMcp() {
  return readJSON(MCP_FILE, {});
}

function writeMcp(data) {
  return writeJSON(MCP_FILE, data);
}

// ---- lsp ----

// Raw LSP server table. core/lsp validates and expands it; this module only
// owns where the file lives.
function readLsp() {
  return readJSON(LSP_FILE, {});
}

function writeLsp(data) {
  return writeJSON(LSP_FILE, data);
}

// ---- providers ----
// Provider file paths and raw read/write live in lib/provider-config.js so
// providers/ adapters can reach them without importing core.

function enabledModels(provider) {
  return ((provider && provider.models) || []).filter((m) => m && m.name && m.enabled === true);
}

// Provider credentials plus its first enabled model. Used by services that
// need a provider view without resolving a whole turn target.
function resolveProvider(name) {
  if (!name) return null;
  const p = findProvider(name);
  if (!p) return null;
  const models = enabledModels(p);
  return {
    name: p.name,
    baseUrl: p.base_url,
    apiKey: p.api_key,
    model: models.length ? models[0].name : null,
  };
}

// Resolve one turn's model target. Explicit { provider, model, baseUrl, apiKey }
// wins; otherwise settings are used; otherwise the first enabled model.
// Throws when no usable provider/model exists (fail fast at startup).
function resolveTarget({ provider, model, baseUrl, apiKey, settings, providers } = {}) {
  const st = settings || readSettings();
  const list = providers || readProviders();
  const wantedProvider = provider || st.provider || null;
  const wantedModel = model || st.model || null;

  // Resolve a known model to its serving provider before honoring the wanted
  // provider: the composer may override the session profile's model while the
  // profile still pins the old provider. Never send a model name to a provider
  // that does not serve it.
  const modelProvider = wantedModel
    ? list.find((p) => enabledModels(p).some((m) => m.name === wantedModel)) || null
    : null;
  const chosen =
    modelProvider ||
    (wantedProvider ? list.find((p) => p.name === wantedProvider) || null : null) ||
    list.find((p) => enabledModels(p).length > 0) ||
    null;
  if (!chosen) {
    throw new Error("no provider configured: add an enabled model to user/providers.json");
  }

  // When both provider and model are unmatched, the fallback provider keeps
  // its own enabled model: wantedModel may be a preset placeholder (e.g.
  // local-mock / mock-model) that no real provider serves.
  const enabled = enabledModels(chosen);
  const modelName = enabled.some((m) => m.name === wantedModel)
    ? wantedModel
    : (enabled[0] && enabled[0].name);
  if (!modelName) {
    throw new Error('provider "' + chosen.name + '" has no enabled model');
  }
  return {
    provider: chosen.name,
    model: modelName,
    baseUrl: baseUrl || chosen.base_url || null,
    apiKey: apiKey || chosen.api_key || null,
  };
}

// Compatibility helper for createCore(config) callers that pass explicit fields.
function resolveDefaultFromProviders(config = {}) {
  const target = resolveTarget({
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
  });
  return Object.assign({}, config, target);
}

// ---- context window ----

function resolveContextWindow({ provider, model, settings } = {}) {
  const st = settings || readSettings();
  const providers = readProviders();
  for (const p of providers) {
    if (provider && p.name !== provider) continue;
    for (const m of p.models || []) {
      if (model && m.name !== model) continue;
      const cw = typeof m === "object" ? Number(m.context_window) : NaN;
      if (Number.isFinite(cw) && cw > 0) return Math.floor(cw);
    }
  }
  const fromSettings = Number(st.contextWindow);
  if (Number.isFinite(fromSettings) && fromSettings > 0) return Math.floor(fromSettings);
  return compaction.DEFAULT_CONTEXT_WINDOW;
}

// ---- reasoning parameter mapping ----

function reasoningParamFor(baseUrl) {
  const target = String(baseUrl || "").replace(/\/$/, "");
  if (!target) return "reasoning_effort";
  const p = readProviders().find((x) => String(x.base_url || "").replace(/\/$/, "") === target);
  return (p && p.reasoning_param) || "reasoning_effort";
}

// ---- generic permission files (raw shape, for settings UI) ----

function readPermissionFile(file, fallback) {
  return readJSON(file, fallback);
}

function writePermissionFile(file, data) {
  return writeJSON(file, data);
}

function permissionsSnapshot() {
  return {
    permissions: readPermissionFile(PERMISSIONS_FILE, { default: "ask", tools: [] }),
    bashPolicy: readPermissionFile(BASH_POLICY_FILE, { default: "ask", rules: [] }),
    fsPolicy: readPermissionFile(FS_POLICY_FILE, { rules: [] }),
  };
}

function readPermissionsRaw() {
  return readPermissionFile(PERMISSIONS_FILE, { default: "ask", tools: [] });
}

function writePermissionsRaw(data) {
  return writePermissionFile(PERMISSIONS_FILE, data);
}

function readBashPolicyRaw() {
  return readPermissionFile(BASH_POLICY_FILE, { default: "ask", rules: [] });
}

function writeBashPolicyRaw(data) {
  return writePermissionFile(BASH_POLICY_FILE, data);
}

function readFsPolicyRaw() {
  return readPermissionFile(FS_POLICY_FILE, { rules: [] });
}

function writeFsPolicyRaw(data) {
  return writePermissionFile(FS_POLICY_FILE, data);
}

// ---- goal (docs/agents/goal.md §8) ----
// user/goal.json: { "defaultMaxGoalRounds": 256 }. Only the goal module's own
// deployment values live here; tool prompt variables belong to toolpacks.json.
const DEFAULT_MAX_GOAL_ROUNDS = 256;

function readGoalRaw() {
  const data = readJSON(GOAL_FILE, {});
  return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}

function readGoalConfig() {
  const raw = readGoalRaw();
  const maxRounds = raw.defaultMaxGoalRounds;
  const defaultMaxGoalRounds = Number.isSafeInteger(maxRounds) && maxRounds > 0 ? maxRounds : DEFAULT_MAX_GOAL_ROUNDS;
  return { defaultMaxGoalRounds };
}

// user/router.json holds the single interaction area's mutable state. There is
// one page, so no entity row is needed: the router holder and its governance
// session binding are deployment facts, not rows in the business store.
const DEFAULT_ROUTER_STATE = { router_holder: "agent", governance_session_id: null };

function readRouterRaw() {
  const data = readJSON(ROUTER_FILE, {});
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ...DEFAULT_ROUTER_STATE };
  const holder = data.router_holder === "human" ? "human" : "agent";
  const sessionId = Number.isSafeInteger(Number(data.governance_session_id))
    ? Number(data.governance_session_id)
    : null;
  return { router_holder: holder, governance_session_id: sessionId };
}

function writeRouterState(patch) {
  const next = { ...readRouterRaw(), ...(patch || {}) };
  return writeJSON(ROUTER_FILE, next);
}

const __exports = {
  USER_DIR,
  SETTINGS_FILE,
  MCP_FILE,
  LSP_FILE,
  PROVIDERS_FILE,
  ASR_PROVIDERS_FILE,
  T9N_PROVIDERS_FILE,
  PERMISSIONS_FILE,
  BASH_POLICY_FILE,
  FS_POLICY_FILE,
  GOAL_FILE,
  ROUTER_FILE,
  readJSON,
  writeJSON,
  readSettings,
  writeSettings,
  readMcp,
  writeMcp,
  readLsp,
  writeLsp,
  readProviders,
  writeProviders,
  findProvider,
  enabledModels,
  resolveProvider,
  resolveTarget,
  resolveDefaultFromProviders,
  resolveContextWindow,
  reasoningParamFor,
  readPermissionFile,
  writePermissionFile,
  permissionsSnapshot,
  readPermissionsRaw,
  writePermissionsRaw,
  readBashPolicyRaw,
  writeBashPolicyRaw,
  readFsPolicyRaw,
  writeFsPolicyRaw,
  readGoalRaw,
  readGoalConfig,
  readRouterRaw,
  writeRouterState,
};
export { USER_DIR, SETTINGS_FILE, MCP_FILE, LSP_FILE, PROVIDERS_FILE, ASR_PROVIDERS_FILE, T9N_PROVIDERS_FILE, PERMISSIONS_FILE, BASH_POLICY_FILE, FS_POLICY_FILE, ROUTER_FILE, readJSON, writeJSON, readSettings, writeSettings, readMcp, writeMcp, readLsp, writeLsp, readProviders, writeProviders, findProvider, enabledModels, resolveProvider, resolveTarget, resolveDefaultFromProviders, resolveContextWindow, reasoningParamFor, readPermissionFile, writePermissionFile, permissionsSnapshot, readPermissionsRaw, writePermissionsRaw, readBashPolicyRaw, writeBashPolicyRaw, readFsPolicyRaw, writeFsPolicyRaw, readRouterRaw, writeRouterState };
export default __exports;
