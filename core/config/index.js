"use strict";

// Single source of user configuration: file paths, raw readers/writers, and the
// provider/model/context-window resolvers. Every service (agent, loops, model,
// compaction, rpc) goes through this module instead of reading user/*.json on
// its own.

import fs from "fs";
import path from "path";
import compaction from "./../compaction.js";
import { effectiveSettings } from "./../../lib/agent-profile/index.js";
import { readServiceToken } from "./../../lib/channel-token.js";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __pathDirname } from "node:path";
const __dirname = __pathDirname(__fileURLToPath(import.meta.url));


const USER_DIR = path.join(__dirname, "..", "..", "user");
const SETTINGS_FILE = path.join(USER_DIR, "settings.json");
const MCP_FILE = path.join(USER_DIR, "mcp.json");
const LSP_FILE = path.join(USER_DIR, "lsp.json");
const PROVIDERS_FILE = path.join(USER_DIR, "providers.json");
const ASR_PROVIDERS_FILE = path.join(USER_DIR, "asr-providers.json");
const T9N_PROVIDERS_FILE = path.join(USER_DIR, "t9n-providers.json");
const PERMISSIONS_FILE = path.join(USER_DIR, "permissions.json");
const BASH_POLICY_FILE = path.join(USER_DIR, "bash-policy.json");
const FS_POLICY_FILE = path.join(USER_DIR, "fs-policy.json");
const GOAL_FILE = path.join(USER_DIR, "goal.json");
const ROUTER_FILE = path.join(USER_DIR, "router.json");
const ROUTER_WORKERS_DIR = path.join(USER_DIR, "router", "workers");
const DEFAULT_WORKER_TYPES_DIR = path.join(__dirname, "..", "..", "assets", "router", "workers");
const WORKER_DATA_DIR = path.join(__dirname, "..", "..", "data", "workers");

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

// Provider config is split by purpose: llm (providers.json, kept for the
// existing model-discovery scripts and user data), asr, and t9n. The type
// argument selects the file; unknown types fall back to llm.
const PROVIDER_FILES = {
  llm: PROVIDERS_FILE,
  asr: ASR_PROVIDERS_FILE,
  t9n: T9N_PROVIDERS_FILE,
};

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
function resolveTarget({ provider, model, baseUrl, apiKey, settings } = {}) {
  const st = settings || readSettings();
  const providers = readProviders();
  const wantedProvider = provider || st.provider || null;
  const wantedModel = model || st.model || null;

  let chosen = null;
  if (wantedProvider) chosen = providers.find((p) => p.name === wantedProvider) || null;
  if (!chosen && wantedModel) {
    chosen = providers.find((p) => enabledModels(p).some((m) => m.name === wantedModel)) || null;
  }
  // Both wantedProvider and wantedModel were unmatched: the fallback provider
  // must keep its own enabled model, since wantedModel may be a preset
  // placeholder (e.g. local-mock / mock-model) that no real provider serves.
  let fallback = false;
  if (!chosen) {
    fallback = true;
    chosen = providers.find((p) => enabledModels(p).length > 0) || null;
  }
  if (!chosen) {
    throw new Error("no provider configured: add an enabled model to user/providers.json");
  }

  const enabled = enabledModels(chosen);
  const modelName = !fallback || enabled.some((m) => m.name === wantedModel)
    ? (wantedModel || (enabled[0] && enabled[0].name))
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

// A worker type decides how an instance is driven; its template lives in
// assets. Instances are created per workspace under
// user/router/workers/<type>/<workspace_id>/<n>.json. The instance number is
// unique only inside a workspace, so an instance is addressed by the pair
// (workspace_id, instance). The bridge itself is one type-level process.
function readWorkerTypeTemplate(type) {
  const file = path.join(DEFAULT_WORKER_TYPES_DIR, `${type}.json`);
  const data = readJSON(file, null);
  if (!data || typeof data.command !== "string" || !data.command.trim()) {
    throw new Error("worker type template is missing or invalid: " + file);
  }
  return data;
}

function instanceFile(type, workspaceId, instance) {
  return path.join(ROUTER_WORKERS_DIR, type, String(workspaceId), `${instance}.json`);
}

function buildInstance(type, workspaceId, instance, data) {
  const template = readWorkerTypeTemplate(type);
  const instanceEnv = data.env && typeof data.env === "object" && !Array.isArray(data.env) ? data.env : {};
  const workspace = typeof data.workspace === "string" ? data.workspace : "";
  return {
    id: `${type}:${workspaceId}:${instance}`,
    type,
    workspace_id: workspaceId,
    instance,
    workspace,
    name: typeof data.name === "string" ? data.name : `${path.basename(workspace) || workspaceId} #${instance}`,
    description: typeof data.description === "string" ? data.description : (template.description || ""),
    command: typeof data.command === "string" && data.command.trim() ? data.command : template.command,
    args: Array.isArray(data.args) ? data.args.filter((arg) => typeof arg === "string") : (Array.isArray(template.args) ? template.args.slice() : []),
    env: { ...(template.env || {}), ...instanceEnv },
    endpoint: typeof template.endpoint === "string" ? template.endpoint : "",
    host: typeof template.host === "string" ? template.host : "127.0.0.1",
    bridgePort: Number.isInteger(template.bridgePort) ? template.bridgePort : 0,
    user: typeof template.user === "string" ? template.user : "",
    bridgeToken: typeof template.bridgeToken === "string" ? template.bridgeToken : "",
  };
}

// The bridge and router share one token file, the same way the channel service
// does. A worker may override it via `bridgeToken` or an env var.
function readBridgeToken({ env = process.env } = {}) {
  if (env && env.WORKER_BRIDGE_TOKEN) return String(env.WORKER_BRIDGE_TOKEN);
  return readServiceToken({ dir: WORKER_DATA_DIR, env: { ...env, CHANNEL_SERVICE_TOKEN: "" } });
}

function readWorkersRaw() {
  let typeDirs = [];
  try {
    typeDirs = fs.readdirSync(ROUTER_WORKERS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (_) {
    typeDirs = [];
  }
  const workers = [];
  for (const type of typeDirs) {
    let wsDirs = [];
    try {
      wsDirs = fs.readdirSync(path.join(ROUTER_WORKERS_DIR, type), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((a, b) => Number(a) - Number(b));
    } catch (_) {
      wsDirs = [];
    }
    for (const ws of wsDirs) {
      const workspaceId = Number(ws);
      if (!Number.isSafeInteger(workspaceId)) continue;
      let files = [];
      try {
        files = fs.readdirSync(path.join(ROUTER_WORKERS_DIR, type, ws))
          .filter((name) => name.endsWith(".json"))
          .sort((a, b) => Number(a.slice(0, -5)) - Number(b.slice(0, -5)));
      } catch (_) {
        files = [];
      }
      for (const file of files) {
        const instance = Number(file.slice(0, -5));
        if (!Number.isSafeInteger(instance)) continue;
        const data = readJSON(path.join(ROUTER_WORKERS_DIR, type, ws, file), null);
        if (!data || typeof data !== "object" || Array.isArray(data)) continue;
        workers.push(buildInstance(type, workspaceId, instance, data));
      }
    }
  }
  return workers;
}

function findWorker({ workspace_id, instance, type = "codebuddy" } = {}) {
  const ws = Number(workspace_id);
  const n = Number(instance);
  if (!Number.isSafeInteger(ws) || !Number.isSafeInteger(n)) return null;
  return readWorkersRaw().find((worker) => worker.type === type && worker.workspace_id === ws && worker.instance === n) || null;
}

function createWorkerInstance({ workspace_id, workspace, type = "codebuddy", name = "", description = "" } = {}) {
  const ws = Number(workspace_id);
  if (!Number.isSafeInteger(ws) || ws <= 0) throw new Error("workspace_id must be a positive integer");
  if (typeof workspace !== "string" || !workspace.trim()) throw new Error("workspace path is required");
  readWorkerTypeTemplate(type);
  const existing = readWorkersRaw().filter((worker) => worker.type === type && worker.workspace_id === ws);
  const instance = existing.reduce((max, worker) => Math.max(max, worker.instance), 0) + 1;
  const file = instanceFile(type, ws, instance);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const data = { workspace: workspace.trim(), workspace_id: ws, instance };
  if (name) data.name = name;
  if (description) data.description = description;
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
  return buildInstance(type, ws, instance, data);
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
  ROUTER_WORKERS_DIR,
  DEFAULT_WORKER_TYPES_DIR,
  WORKER_DATA_DIR,
  readBridgeToken,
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
  readWorkerTypeTemplate,
  readWorkersRaw,
  findWorker,
  createWorkerInstance,
};
export { USER_DIR, SETTINGS_FILE, MCP_FILE, LSP_FILE, PROVIDERS_FILE, ASR_PROVIDERS_FILE, T9N_PROVIDERS_FILE, PERMISSIONS_FILE, BASH_POLICY_FILE, FS_POLICY_FILE, ROUTER_FILE, ROUTER_WORKERS_DIR, DEFAULT_WORKER_TYPES_DIR, WORKER_DATA_DIR, readBridgeToken, readJSON, writeJSON, readSettings, writeSettings, readMcp, writeMcp, readLsp, writeLsp, readProviders, writeProviders, findProvider, enabledModels, resolveProvider, resolveTarget, resolveDefaultFromProviders, resolveContextWindow, reasoningParamFor, readPermissionFile, writePermissionFile, permissionsSnapshot, readPermissionsRaw, writePermissionsRaw, readBashPolicyRaw, writeBashPolicyRaw, readFsPolicyRaw, writeFsPolicyRaw, readRouterRaw, writeRouterState, readWorkerTypeTemplate, readWorkersRaw, findWorker, createWorkerInstance };
export default __exports;
