"use strict";

// Channel -> agent profile bindings, stored in user/channel-bindings.json.
//
// New format: { instanceId: { mode: "agent" | "manual", agent?: profileId } }
// Old format (still read): { instanceId: profileId }
//
// "agent" mode runs each inbound message through a profile turn; "manual"
// mode only shows messages in the channel UI for a human to answer. Default
// is "agent" with the main profile. `connected: false` keeps an instance from
// attaching any listener (independent of mode) until the user connects it.

import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./../paths/index.js";

export const DEFAULT_BINDINGS_FILE = path.join(PROJECT_ROOT, "user", "channel-bindings.json");

export function readBindings(file = DEFAULT_BINDINGS_FILE) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return {}; }
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

export function writeBindings(bindings, file = DEFAULT_BINDINGS_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(bindings, null, 2) + "\n");
  return bindings;
}

/** Normalize one entry to { mode, agent, connected, response }. */
export function bindingOf(instanceId, bindings) {
  const fallback = { mode: "agent", agent: null, connected: true, response: null };
  const value = bindings && bindings[String(instanceId)];
  if (value == null) return fallback;
  if (typeof value === "string") return { ...fallback, agent: value || null };
  if (typeof value === "object") {
    return {
      mode: value.mode === "manual" ? "manual" : "agent",
      agent: value.agent ? String(value.agent) : null,
      connected: value.connected !== false,
      response: value.response && typeof value.response === "object" && !Array.isArray(value.response)
        ? value.response
        : null,
    };
  }
  return fallback;
}

/** Write a normalized field back to one instance's binding entry. */
export function updateBinding(instanceId, fields, file = DEFAULT_BINDINGS_FILE) {
  const bindings = readBindings(file);
  const key = String(instanceId);
  const previous = bindingOf(key, bindings);
  // Preserve legacy string bindings as an object when updating anything.
  const next = {
    mode: previous.mode,
    agent: previous.agent,
    connected: previous.connected,
  };
  if (previous.response) next.response = previous.response;
  Object.assign(next, fields);
  if (next.response == null) delete next.response;
  bindings[key] = next;
  writeBindings(bindings, file);
  return bindingOf(key, bindings);
}

/** All instances explicitly bound to a profile id. */
export function boundTo(profileId, bindings) {
  return Object.keys(bindings || {}).filter((id) => bindingOf(id, bindings).agent === profileId);
}

export default { DEFAULT_BINDINGS_FILE, readBindings, writeBindings, bindingOf, boundTo };
