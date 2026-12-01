"use strict";

// RPC domain loader. Each handlers/<domain>.js module default-exports a
// `define<Domain>Commands(rpc)` function. Commands have no ordering dependency,
// so the directory is discovered instead of being registered by hand: adding a
// domain is one new file and no edit to this composition root.

import fs from "fs";
import path from "path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { RpcRegistry } from "./registry.js";
import { ControlPlane } from "./../control-plane/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HANDLERS_DIR = path.join(__dirname, "handlers");

async function loadRpcDomains(rpc, handlersDir) {
  let entries;
  try {
    entries = await fs.promises.readdir(handlersDir, { withFileTypes: true });
  } catch (err) {
    throw new Error(`rpc handlers directory not found: ${handlersDir}`);
  }

  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js") && entry.name !== "index.js")
    .map((entry) => entry.name)
    .sort();

  for (const name of files) {
    const file = path.join(handlersDir, name);
    let mod;
    try {
      mod = await import(pathToFileURL(file).href);
    } catch (err) {
      err.message = `failed to load rpc domain ${name}: ${err.message}`;
      throw err;
    }
    if (typeof mod.default !== "function") {
      throw new Error(`rpc domain ${name} must default-export a define<Domain>Commands function`);
    }
    mod.default(rpc);
  }
  return files.length;
}

export async function createRpc(core, { handlersDir = DEFAULT_HANDLERS_DIR, strict = true } = {}) {
  const rpc = new RpcRegistry(core, { strict });
  const domains = await loadRpcDomains(rpc, handlersDir);
  rpc.domainCount = domains;
  // The RPC surface is the transport adapter; ControlPlane owns policy,
  // confirmation and audit. Handlers above have already been registered.
  const controlPlane = new ControlPlane({ core, rpc });
  rpc.controlPlane = controlPlane;
  if (core && typeof core === "object") core.controlPlane = controlPlane;
  return rpc;
}

const __exports = { createRpc, RpcRegistry };
export { RpcRegistry };
export default __exports;
