"use strict";

// Consumer connection manager. A channel instance is usable only when its
// service answers /health with status "running". Unreachable or stopped
// services are recorded as unavailable — no listener is created and no
// retries happen. The user brings the service up and clicks reconnect in the
// channel page; that calls reconnect() which re-probes and attaches.

import path from "node:path";
import { channelEnv, consumerToken } from "./../channel-service/mode.js";
import { bindingOf, readBindings, updateBinding, DEFAULT_BINDINGS_FILE } from "./bindings.js";

const HEALTH_TIMEOUT_MS = 3000;

async function probe(endpoint, token, log, fetchImpl = globalThis.fetch) {
  try {
    const response = await fetchImpl(`${endpoint}/health`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!response.ok) return { ok: false, reason: `health http ${response.status}` };
    const body = await response.json();
    const status = body && body.status && body.status.status;
    if (status && status !== "running") return { ok: false, reason: `service status "${status}"` };
    return {
      ok: true,
      features: Array.isArray(body.features) ? body.features : [],
      tokenPresent: Boolean(token),
    };
  } catch (err) {
    return { ok: false, reason: (err && err.message) || String(err) };
  }
}

export function createConnectionManager({
  core, targets, sessions, dataRoot, historyManager = null, log = () => {},
  attach, fetchImpl = globalThis.fetch, bindingsFile = DEFAULT_BINDINGS_FILE,
} = {}) {
  if (!core || !core.channelServices) throw new TypeError("connection manager needs core.channelServices");
  if (typeof attach !== "function") throw new TypeError("connection manager needs an attach function");
  const records = new Map(); // id -> { target, listener }
  const token = consumerToken({ dataRoot });
  // Re-read on each connect so UI toggles take effect without a restart.
  const currentBindings = () => readBindings(bindingsFile);

  function setEntry(id, fields) {
    const current = core.channelServices.get(id) || {};
    core.channelServices.set(id, Object.assign({}, current, fields));
  }

  function detach(id) {
    const rec = records.get(id);
    if (!rec || !rec.listener) return;
    try { rec.listener.stop(); } catch (_) { /* already stopped */ }
    try { if (rec.listener.closeHistory) rec.listener.closeHistory(); } catch (_) { /* no reader */ }
    records.set(id, { ...rec, listener: null });
  }

  function attachTarget(target, health) {
    const listener = attach(core, {
      endpoint: target.endpoint,
      instanceId: target.id,
      token,
      canPromptUser: health.features.includes("interactions"),
      interactions: health.features.includes("interactions"),
      resolveSession: (message) => sessions.resolve(message),
      historyReader: historyManager ? historyManager.readerFor(target.id) : null,
      historyFile: process.env[channelEnv(target.id, "HISTORY_DB")]
        || process.env.CHANNEL_HISTORY_DB
        || path.join(dataRoot, "channels", `history-${target.id}.db`),
      archiveDir: process.env[channelEnv(target.id, "ARCHIVE_DIR")]
        || process.env.CHANNEL_ARCHIVE_DIR
        || path.join(dataRoot, "archive", "channel", target.id),
      dedupeFile: path.join(dataRoot, "channels", `core-dedupe-${target.id}.json`),
      log,
    });
    records.set(target.id, { target, listener });
    setEntry(target.id, {
      available: true,
      connected: true,
      mode: "agent",
      reason: null,
      endpoint: target.endpoint,
      features: health.features,
      tokenPresent: health.tokenPresent,
      listener,
    });
    return listener;
  }

  async function connect(target, { force = false } = {}) {
    const health = await probe(target.endpoint, token, log, fetchImpl);
    if (!health.ok) {
      setEntry(target.id, {
        available: false,
        reason: health.reason,
        endpoint: target.endpoint,
        features: [],
        tokenPresent: Boolean(token),
        listener: null,
      });
      log(`[channel] ${target.id} unavailable: ${health.reason}`);
      return false;
    }
    const binding = bindingOf(target.id, currentBindings());
    if (!binding.connected && !force) {
      setEntry(target.id, {
        available: true,
        connected: false,
        mode: binding.mode,
        reason: "user disconnected",
        endpoint: target.endpoint,
        features: health.features,
        tokenPresent: health.tokenPresent,
        listener: null,
      });
      log(`[channel] ${target.id} is disconnected by user`);
      return true;
    }
    if (binding.mode === "manual") {
      // Manual instances do not attach a turn-running listener at startup.
      // The channel page attaches its own streaming subscription on demand.
      setEntry(target.id, {
        available: true,
        connected: true,
        mode: "manual",
        reason: null,
        endpoint: target.endpoint,
        features: health.features,
        tokenPresent: health.tokenPresent,
        listener: null,
      });
      log(`[channel] ${target.id} is manual: service reachable, no listener attached`);
      return true;
    }
    attachTarget(target, health);
    log(`[channel] ${target.id} connected to ${target.endpoint}`);
    return true;
  }

  return {
    // Probe every configured target once at startup. Only reachable, running
    // services get a listener; the rest are marked unavailable.
    async start() {
      for (const target of targets) {
        records.set(target.id, { target, listener: null });
        await connect(target);
      }
      return this.status();
    },
    // Re-probe one instance on user request (channel page "connect" button).
    // force=true ignores a persisted connected:false and writes it back true.
    async reconnect(instanceId) {
      const id = String(instanceId);
      const rec = records.get(id);
      if (!rec) return { ok: false, error: `unknown channel "${id}"` };
      detach(id);
      updateBinding(id, { connected: true }, bindingsFile);
      const ok = await connect(rec.target, { force: true });
      return ok ? { ok: true } : { ok: false, error: core.channelServices.get(id).reason };
    },
    // User-initiated disconnect: detach the listener and persist the choice.
    disconnect(instanceId) {
      const id = String(instanceId);
      const rec = records.get(id);
      if (!rec) return { ok: false, error: `unknown channel "${id}"` };
      detach(id);
      updateBinding(id, { connected: false }, bindingsFile);
      setEntry(id, {
        available: true,
        connected: false,
        reason: "user disconnected",
        listener: null,
      });
      log(`[channel] ${id} disconnected by user`);
      return { ok: true };
    },
    status(instanceId = null) {
      const row = (id) => {
        const entry = core.channelServices.get(id);
        return {
          instanceId: id,
          available: entry && entry.available,
          connected: entry ? entry.connected !== false : false,
          reason: entry && entry.reason,
        };
      };
      if (instanceId != null) {
        return core.channelServices.has(String(instanceId)) ? row(String(instanceId)) : null;
      }
      return [...core.channelServices.keys()].map(row);
    },
    stopAll() {
      for (const id of records.keys()) detach(id);
    },
  };
}

export default { createConnectionManager };
