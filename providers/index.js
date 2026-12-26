"use strict";
// providers/ runner: load adapters from three subdirectories (llm/asr/t9n),
// each declaring its type by directory. LLM adapters are discovery-style
// (fetch /models + adapt); ASR/T9N adapters are declarative (defaults only).
//
//   llm  -> user/providers.json        (fetch/adapt + merge, preserves user edits)
//   asr  -> user/asr-providers.json    (declarative defaults, no overwrite of api_key)
//   t9n  -> user/t9n-providers.json    (declarative defaults, no overwrite of api_key)
//
// Provider file read/write goes through lib/provider-config, the shared
// source of truth, instead of a duplicated minimal implementation.

import fs from "fs";
import path from "path";
import { fileURLToPath as __fileURLToPath, pathToFileURL } from "node:url";
import { dirname as __pathDirname } from "node:path";
import { readProviders, writeProviders } from "./../lib/provider-config.js";

const __dirname = __pathDirname(__fileURLToPath(import.meta.url));

const ROOT = path.join(__dirname, "..");
const PROVIDERS_DIR = __dirname;
const USER_DIR = path.join(ROOT, "user");
const RAW_DIR = path.join(USER_DIR, "providers");
const TYPES = ["llm", "asr", "t9n"];

async function loadProviderModules() {
  const mods = [];
  for (const type of TYPES) {
    const dir = path.join(PROVIDERS_DIR, type);
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((f) => /\.js$/.test(f));
    for (const f of files) {
      const ns = await import(pathToFileURL(path.join(dir, f)).href);
      const mod = ns.default && ns.default.name ? ns.default : ns;
      if (!mod || !mod.name) {
        console.warn(`[providers] 跳过 ${type}/${f}：缺少 name 导出`);
        continue;
      }
      mods.push({ ...mod, type, sourceDir: type });
    }
  }
  return mods;
}

function rawPathFor(name) {
  return path.join(RAW_DIR, name + ".json");
}

// Merge LLM models: incoming (from remote) wins on fields, but user-maintained
// effort/fee/enabled survive. Keyed by model name.
function mergeModels(existingModels, incoming) {
  const byName = {};
  (existingModels || []).forEach((m) => { if (m && m.name) byName[m.name] = m; });
  return (incoming || []).map((m) => {
    const ex = byName[m.name];
    if (!ex) return m;
    const out = Object.assign({}, m);
    if (ex.effort && !out.effort) out.effort = ex.effort;
    if (ex.fee && ex.fee !== "unknown" && (!out.fee || out.fee === "unknown")) out.fee = ex.fee;
    if (ex.enabled) out.enabled = true;
    return out;
  });
}

async function runLlm(mod) {
  let raw;
  try {
    raw = await mod.fetch();
  } catch (e) {
    raw = { provider: mod.name, base_url: mod.baseUrl || null, fetchedAt: new Date().toISOString(), status: 0, body: String(e.message || e), error: true };
  }
  fs.mkdirSync(RAW_DIR, { recursive: true });
  fs.writeFileSync(rawPathFor(mod.name), JSON.stringify(raw, null, 2));
  console.log(`[fetch] status=${raw.status} -> ${path.relative(ROOT, rawPathFor(mod.name))}`);
  if (raw.error || (raw.status && raw.status >= 400)) {
    console.warn("[fetch] 拉取失败，跳过 adapt 与写回，保留现有配置。");
    return;
  }

  const adapted = mod.adapt(raw) || {};
  const incoming = Array.isArray(adapted.models) ? adapted.models : [];
  if (incoming.length === 0) {
    console.warn("[adapt] 适配出 0 个模型，跳过写回，保留现有配置。");
    return;
  }
  console.log(`[adapt] 适配出 ${incoming.length} 个模型`);

  const providers = readProviders("llm");
  let p = providers.find((x) => x.name === mod.name);
  if (!p) {
    p = { name: mod.name, base_url: mod.baseUrl || null, api_key: null, description: null, models: [] };
    providers.push(p);
    console.log(`[merge] 新增 provider ${mod.name}`);
  }
  if (p.base_url == null && mod.baseUrl) p.base_url = mod.baseUrl;
  if (p.api_key == null && mod.apiKey) p.api_key = mod.apiKey;
  if (p.description == null && adapted.description) p.description = adapted.description;
  if (p.reasoning_param == null && (mod.reasoningParam || adapted.reasoning_param)) {
    p.reasoning_param = mod.reasoningParam || adapted.reasoning_param;
  }
  p.models = mergeModels(p.models, incoming);
  writeProviders(providers, "llm");
  console.log(`[merge] 写回 user/providers.json（${mod.name} 现有 ${p.models.length} 个模型）`);
}

// Declarative ASR/T9N: write a default entry only when the provider is absent.
// Never overwrite user-filled fields (especially api_key / model).
function runDeclarative(mod) {
  const type = mod.type;
  const list = readProviders(type);
  if (list.some((p) => p.name === mod.name)) {
    console.log(`[${type}] ${mod.name} 已存在，跳过默认写入（保留用户配置）。`);
    return;
  }
  const defaults = typeof mod.defaults === "function" ? mod.defaults() : {
    name: mod.name,
    base_url: mod.baseUrl || null,
    api_key: "",
    model: mod.model || null,
  };
  list.push(defaults);
  writeProviders(list, type);
  const file = type === "asr" ? "asr-providers.json" : "t9n-providers.json";
  console.log(`[${type}] 写入默认 provider ${mod.name} -> user/${file}`);
}

async function runOne(mod) {
  console.log(`\n=== ${mod.type}/${mod.name} ===`);
  if (mod.type === "llm") {
    await runLlm(mod);
  } else {
    runDeclarative(mod);
  }
}

async function main() {
  const arg = process.argv[2];
  const mods = await loadProviderModules();
  let targets = mods;
  if (arg) {
    targets = mods.filter((m) => m.name === arg || m.type === arg);
    if (targets.length === 0) {
      console.error(`[providers] 未找到 provider/type "${arg}"。可用：${mods.map((m) => m.type + "/" + m.name).join(", ") || "（无）"}`);
      process.exit(1);
    }
  }
  if (targets.length === 0) {
    console.error("[providers] providers/ 下没有可用模块。");
    process.exit(1);
  }
  for (const mod of targets) {
    try {
      await runOne(mod);
    } catch (e) {
      console.error(`[providers] ${mod.name} 处理异常：${e.message || e}`);
    }
  }
  console.log("\n[providers] 完成。");
}

main().catch((e) => {
  console.error("[providers] 运行失败:", e.message || e);
  process.exit(1);
});
