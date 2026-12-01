// Router dispatch cwd descriptor. A path alone is ambiguous once the worker may
// live on another host: `host` means the path belongs to the router/Cur host,
// `remote` means it belongs to the worker/bridge host. The router resolves a
// host path locally; a remote path is forwarded untouched for the bridge.

import path from "node:path";

const MACHINES = new Set(["host", "remote"]);

export function normalizeCwd(value) {
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("cwd must be an object with path and machine");
  }
  if (typeof value.path !== "string" || !value.path.trim()) {
    throw new TypeError("cwd.path must be a non-empty string");
  }
  if (!MACHINES.has(value.machine)) {
    throw new TypeError('cwd.machine must be "host" or "remote"');
  }
  return { path: value.path, machine: value.machine };
}

export function outboundCwd(cwd, { base = process.cwd() } = {}) {
  if (!cwd) return null;
  if (cwd.machine === "host") {
    return { path: path.resolve(base, cwd.path), machine: "host" };
  }
  return { path: cwd.path, machine: "remote" };
}

export default { normalizeCwd, outboundCwd };
