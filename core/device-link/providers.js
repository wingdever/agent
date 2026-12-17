"use strict";

// device.config.providers.* handlers. Provider I/O is injected so this module
// stays pure and testable: the composition root passes core/config's
// readProviders/writeProviders. Shapes follow agent-specs v1 config/providers
// and v2 device-link commands.md: type selects llm/asr/t9n, payload/providers
// wrap the array, merge keys by name and keeps a peer api_key when incoming is
// empty.

const TYPES = new Set(["llm", "asr", "t9n"]);

function normalizeType(type) {
  if (type === undefined || type === null || type === "") return "llm";
  if (!TYPES.has(type)) throw new Error(`invalid provider type: ${type}`);
  return type;
}

function arrayOf(value, field) {
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  return value.filter((p) => p && typeof p === "object" && typeof p.name === "string");
}

function createProviderHandlers({ readProviders, writeProviders }) {
  if (typeof readProviders !== "function" || typeof writeProviders !== "function") {
    throw new TypeError("provider handlers need readProviders/writeProviders");
  }

  // get -> { providers }
  function get(params = {}) {
    const type = normalizeType(params.type);
    return { providers: readProviders(type) };
  }

  // upsert -> merge by name, do not drop unmentioned entries.
  function upsert(params = {}) {
    const type = normalizeType(params.type);
    const incoming = arrayOf(params.payload, "payload");
    const current = readProviders(type);
    const byName = new Map(current.map((p) => [p.name, p]));
    for (const p of incoming) byName.set(p.name, { ...byName.get(p.name), ...p });
    const next = [...byName.values()];
    writeProviders(next, type);
    return { ok: true, applied: incoming.map((p) => p.name) };
  }

  // sync -> replace the whole list, or merge with peer-preserving api_key.
  function sync(params = {}) {
    const type = normalizeType(params.type);
    const incoming = arrayOf(params.providers, "providers");
    const mode = params.mode === undefined ? "merge" : params.mode;
    if (mode !== "merge" && mode !== "replace") {
      throw new Error(`invalid sync mode: ${mode}`);
    }
    let next;
    if (mode === "replace") {
      next = incoming;
    } else {
      const byName = new Map(readProviders(type).map((p) => [p.name, p]));
      for (const p of incoming) {
        const peer = byName.get(p.name) || {};
        const merged = { ...peer, ...p };
        // Empty incoming api_key keeps the value already on this device.
        if (!p.api_key && peer.api_key) merged.api_key = peer.api_key;
        byName.set(p.name, merged);
      }
      next = [...byName.values()];
    }
    writeProviders(next, type);
    return { ok: true, applied: incoming.map((p) => p.name) };
  }

  return {
    "device.config.providers.get": get,
    "device.config.providers.upsert": upsert,
    "device.config.providers.sync": sync,
  };
}

const __exports = { createProviderHandlers, TYPES, normalizeType };
export { createProviderHandlers, TYPES, normalizeType };
export default __exports;
