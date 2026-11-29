#!/usr/bin/env node

"use strict";

// Registry consistency check for parallel development.
//
// It does not import application code: scripts/ is a leaf layer. Static shapes
// are enough to catch the conflicts that matter before a patch is merged.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOOL_NAME = /^[a-z][a-z0-9_]*$/;
const NODE_ID = /^[a-z][a-z0-9-]*$/;
const CAPABILITY_TAG = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`${path.relative(ROOT, file)}: ${err.message}`);
  }
}

function dirsWithRegistry(parent) {
  if (!fs.existsSync(parent)) return [];
  return fs.readdirSync(parent, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(parent, entry.name))
    .filter((dir) => fs.existsSync(path.join(dir, "registry.json")));
}

function safeEntry(dir, entry) {
  if (typeof entry !== "string" || !entry) return false;
  if (path.isAbsolute(entry) || entry.split(/[\\/]/).includes("..")) return false;
  return fs.existsSync(path.join(dir, entry));
}

function checkTools(errors) {
  const toolsDir = path.join(ROOT, "tools");
  const seen = new Map();
  const count = { tools: 0 };

  for (const entry of fs.readdirSync(toolsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const packName = entry.name;
    const packDir = path.join(toolsDir, packName);
    if (fs.existsSync(path.join(packDir, "registry.json"))) {
      errors.push(`tools/${packName}/registry.json: a registry must live in tools/<pack>/<tool>/`);
    }
    for (const dir of dirsWithRegistry(packDir)) {
    const file = path.join(dir, "registry.json");
    const reg = readJson(file);
    const rel = path.relative(ROOT, file);
    const dirName = path.basename(dir);

    if (!reg || typeof reg !== "object") {
      errors.push(`${rel}: registry must be an object`);
      continue;
    }
    if (!TOOL_NAME.test(reg.name || "")) errors.push(`${rel}: invalid tool name "${reg.name}"`);
    if (!reg.parameters || typeof reg.parameters !== "object" || reg.parameters.type !== "object") {
      errors.push(`${rel}: parameters must be a JSON Schema object`);
    }
    if (reg.mode !== undefined && !["read", "write", "both"].includes(reg.mode)) {
      errors.push(`${rel}: mode must be read, write or both`);
    }
    if (reg.group !== undefined && typeof reg.group !== "string") {
      errors.push(`${rel}: group must be a string`);
    }
    if (reg.requires !== undefined) {
      if (!Array.isArray(reg.requires)) {
        errors.push(`${rel}: requires must be an array of capability tags`);
      } else {
        for (const tag of reg.requires) {
          if (typeof tag !== "string" || !CAPABILITY_TAG.test(tag)) {
            errors.push(`${rel}: invalid capability tag ${JSON.stringify(tag)}`);
          }
        }
        if (new Set(reg.requires).size !== reg.requires.length) {
          errors.push(`${rel}: requires contains duplicate capability tags`);
        }
      }
    }
    const entry = reg.entry || "run.js";
    if (!safeEntry(dir, entry)) errors.push(`${rel}: entry "${entry}" does not exist inside the package`);
    if (!seen.has(reg.name)) seen.set(reg.name, []);
    seen.get(reg.name).push({ dirName, reg, rel });
    count.tools++;
    }
  }

  for (const [name, entries] of seen) {
    if (entries.length < 2) continue;
    const providers = new Set();
    for (const item of entries) {
      const provider = item.reg.provider || item.dirName;
      if (providers.has(provider)) {
        errors.push(`tool "${name}": duplicate provider "${provider}"`);
      }
      providers.add(provider);
    }
    const defaults = entries.filter((item) => item.reg.defaultProvider === true);
    if (defaults.length > 1) {
      errors.push(`tool "${name}": more than one defaultProvider`);
    }
  }

  return count;
}

function checkNodes(errors) {
  const roots = [
    { dir: path.join(ROOT, "core", "loops", "nodes"), builtin: false },
    { dir: path.join(ROOT, "core", "loops", "builtins"), builtin: true },
  ];
  const nodes = new Map();
  const count = { nodes: 0, builtins: 0 };

  for (const root of roots) {
    for (const dir of dirsWithRegistry(root.dir)) {
      const file = path.join(dir, "registry.json");
      const reg = readJson(file);
      const rel = path.relative(ROOT, file);
      const dirName = path.basename(dir);
      const expectedId = root.builtin ? `builtin.${dirName}` : dirName;

      if (reg.id !== expectedId) errors.push(`${rel}: id "${reg.id}" should be "${expectedId}"`);
      if (!NODE_ID.test(dirName) && !root.builtin) errors.push(`${rel}: invalid node directory "${dirName}"`);
      if (reg.type !== (root.builtin ? "builtin" : "core")) errors.push(`${rel}: type should be "${root.builtin ? "builtin" : "core"}"`);
      if (!safeEntry(dir, reg.entry)) errors.push(`${rel}: entry "${reg.entry}" does not exist inside the node`);
      if (!reg.next || typeof reg.next !== "string") errors.push(`${rel}: next is required`);
      nodes.set(reg.id, reg);
      if (root.builtin) count.builtins++;
      else count.nodes++;
    }
  }

  for (const [id, reg] of nodes) {
    if (!nodes.has(reg.next)) {
      errors.push(`node "${id}": next points to unknown node "${reg.next}"`);
    }
  }
  return count;
}

function checkConfigInstances(errors, file, key, dirName) {
  if (!fs.existsSync(file)) return 0;
  const data = readJson(file);
  const items = data && Array.isArray(data[key]) ? data[key] : [];
  const ids = new Set();
  for (const item of items) {
    if (!item || typeof item !== "object") {
      errors.push(`${path.relative(ROOT, file)}: ${key} entries must be objects`);
      continue;
    }
    if (!item.id) errors.push(`${path.relative(ROOT, file)}: ${key} entry needs id`);
    else if (ids.has(item.id)) errors.push(`${path.relative(ROOT, file)}: duplicate ${key} id "${item.id}"`);
    else ids.add(item.id);
    const typeDir = path.join(dirName, String(item.type || ""));
    if (!item.type || !fs.existsSync(path.join(typeDir, "index.js"))) {
      errors.push(`${path.relative(ROOT, file)}: ${key} "${item.id}" has unknown type "${item.type}"`);
    }
  }
  return items.length;
}

export async function checkRegistry({ root = ROOT } = {}) {
  const errors = [];
  const tools = checkTools(errors);
  const nodes = checkNodes(errors);
  const channels = checkConfigInstances(errors, path.join(root, "channels", "channels.example.json"), "channels", path.join(root, "channels"));
  const proxies = checkConfigInstances(errors, path.join(root, "proxies", "proxies.example.json"), "proxies", path.join(root, "proxies"));

  if (errors.length) {
    throw new Error(`registry check failed:\n- ${errors.join("\n- ")}`);
  }
  return { ...tools, ...nodes, channels, proxies };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkRegistry()
    .then((result) => console.log(`[verify] registry ok: ${JSON.stringify(result)}`))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
}
