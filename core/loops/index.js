"use strict";

// Loop (agent-loop) engine registry.
//
// NodeGraph is the single production engine. Bare is a NodeGraph execution
// profile (mode:"bare"), and the persisted turn is the default profile.
// There is no second engine. Any non-production name (including the removed
// `linear`) is rejected by getLoop() and falls back to node-graph.
//
// Each engine module exports async runLoop(core, ctx) and optional resumeLoop.

import fs from "fs";
import path from "path";
import { fileURLToPath as __fileURLToPath, pathToFileURL } from "node:url";
import { dirname as __pathDirname } from "node:path";
const __dirname = __pathDirname(__fileURLToPath(import.meta.url));


// 引擎目录：本文件所在目录
const LOOPS_DIR = __dirname;

// 唯一生产引擎：node-graph（节点化、支持 hook 的引擎，见 docs/runtime/node-graph.md）。
const DEFAULT_ENGINE = "node-graph";
const PRODUCTION_ENGINES = new Set([DEFAULT_ENGINE]);

// Only the production engine is discoverable to callers. Anything else
// (notably linear) is a test fixture, not a runtime option.
function listEngineNames() {
  return [DEFAULT_ENGINE];
}

async function loadEngine(name) {
  // 加载按名称找目录入口或同名单文件；生产侧只会请求 node-graph。
  const candidates = [
    path.join(LOOPS_DIR, name, "index.js"),
    path.join(LOOPS_DIR, name + ".js"),
  ];
  const modPath = candidates.find((p) => fs.existsSync(p));
  if (!modPath) {
    throw new Error("loop engine not found: " + name);
  }
  // ESM 只有动态 import 能按路径加载；统一取 default 与命名空间里的 runLoop
  const ns = await import(pathToFileURL(modPath).href);
  const mod = ns.default && typeof ns.default.runLoop === "function" ? ns.default : ns;
  if (typeof mod.runLoop !== "function") {
    throw new Error("loop engine '" + name + "' must export async runLoop(core, ctx)");
  }
  // `resumeLoop` is optional: an engine that cannot continue a paused turn
  // simply does not export it, and the runtime reports that.
  const engine = { name, runLoop: mod.runLoop };
  if (typeof mod.resumeLoop === "function") engine.resumeLoop = mod.resumeLoop;
  return engine;
}

// 返回指定名称的引擎；非生产引擎与未知名称一律落到 NodeGraph。
async function getLoop(name) {
  const requested = name || DEFAULT_ENGINE;
  if (!PRODUCTION_ENGINES.has(requested)) {
    console.warn("[loops] '" + requested + "' is not a production engine; using '" + DEFAULT_ENGINE + "'");
    return loadEngine(DEFAULT_ENGINE);
  }
  try {
    return await loadEngine(requested);
  } catch (e) {
    if (requested === DEFAULT_ENGINE) throw e;
    console.error("[loops] unknown loop engine '" + requested + "', falling back to '" + DEFAULT_ENGINE + "': " + (e.message || e));
    return loadEngine(DEFAULT_ENGINE);
  }
}

const __exports = { getLoop, listEngineNames, DEFAULT_ENGINE };
export { getLoop, listEngineNames, DEFAULT_ENGINE };
// Subdomain entry: consumers outside core/loops reach node discovery and hook
// config through this file rather than registry.js / loops-config.js.
export { loadNodes, loadNodesAsync, NODES_DIR, BUILTINS_DIR, NODE_KINDS } from "./registry.js";
export { default as loopsConfig } from "./loops-config.js";
export { attach as attachChannelListen } from "./builtins/channel-listen/run.js";
export default __exports;
