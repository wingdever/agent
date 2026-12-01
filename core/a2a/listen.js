"use strict";

// Core-side A2A listener. It is the only place that runs an A2A task: it
// subscribes to the service's event stream, claims a SUBMITTED task, runs one
// ordinary agent turn in the bound session, heartbeats the lease and returns
// the result. The service, not core, owns Task rows and state transitions.
//
// docs/runtime/a2a-service.md §1.1, §4.4, §8, §9.

import crypto from "node:crypto";
import { parseSseChunk } from "../../lib/channel-listen/index.js";
import { chatOptions } from "../../lib/agent-profile/index.js";
import { loadA2AConfig } from "../../lib/a2a-service/config.js";
import { readA2AServiceToken, ensureA2AServiceToken } from "../../lib/a2a-service/token.js";
import { resolveA2AProfile, A2AProfileError } from "./profile.js";
import { bindA2AContext } from "./binder.js";

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELED", "REJECTED"]);
const registry = new Map();

function jsonHeaders(token) {
  return {
    "Content-Type": "application/json",
    "X-A2A-Service-Token": token,
  };
}

function latestText(task) {
  const input = task && task.input && typeof task.input === "object" ? task.input : {};
  const messages = Array.isArray(input.messages) ? input.messages : (input.message ? [input.message] : []);
  const latest = messages[messages.length - 1] || null;
  const parts = latest && Array.isArray(latest.parts) ? latest.parts : [];
  const text = parts
    .map((part) => (part && typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
  return text;
}

function artifactFor(content) {
  if (typeof content !== "string" || !content.trim()) return [];
  return [{
    artifactId: `art-${crypto.randomUUID()}`,
    name: "Answer",
    description: "Final answer from the agent turn",
    parts: [{ kind: "text", text: content }],
  }];
}

function errorBody(error) {
  return {
    code: (error && error.code) || "TURN_FAILED",
    message: String((error && error.message) || error || "turn failed"),
  };
}

/**
 * Start one core-side listener.
 * config: {
 *   endpoint, instance, instanceId?, serviceToken, profile?, loadProfile?,
 *   fetchImpl?, schedule?, log?, heartbeatMs?
 * }
 */
export function attach(core, config = {}) {
  if (!core || !core.agent) throw new TypeError("a2a-listen attach needs core.agent");
  const instance = config.instance || null;
  const instanceId = String(config.instanceId || (instance && instance.id) || "");
  if (!instanceId) throw new TypeError("a2a-listen attach needs instanceId");
  if (!config.endpoint) throw new TypeError("a2a-listen attach needs endpoint");
  const key = `${String(config.endpoint).replace(/\/+$/, "")}|${instanceId}`;
  if (registry.has(key)) return registry.get(key);

  // Startup validation is fail-closed: a missing Profile, an invalid
  // workspace or an explicitly supervised Profile without an interaction
  // channel refuses the attachment instead of silently changing semantics.
  const resolved = resolveA2AProfile(instance || { id: instanceId, agent: "" }, {
    profile: config.profile || null,
    loadProfile: config.loadProfile,
  });
  const serviceToken = config.serviceToken || null;
  if (!serviceToken) throw new TypeError("a2a-listen attach needs serviceToken");

  const fetchImpl = config.fetchImpl || globalThis.fetch;
  const schedule = config.schedule || ((fn, ms) => setTimeout(fn, ms));
  const log = config.log || ((line) => console.log(line));
  const heartbeatMs = Math.max(1000, Number(config.heartbeatMs) || Math.floor((instance?.leaseTtlMs || 60_000) / 3));
  const endpoint = String(config.endpoint).replace(/\/+$/, "");
  const base = `${endpoint}/a2a/${encodeURIComponent(instanceId)}`;

  let stopped = false;
  let since = 0;
  let abort = null;
  const active = new Map(); // taskId -> { agent, leaseToken, timer, cancelled }

  async function post(pathname, body) {
    const response = await fetchImpl(base + pathname, {
      method: "POST",
      headers: jsonHeaders(serviceToken),
      body: JSON.stringify(body || {}),
    });
    let payload = null;
    try { payload = await response.json(); } catch (_) {}
    return { response, payload };
  }

  function stopHeartbeat(entry) {
    if (!entry) return;
    if (entry.timer) clearInterval(entry.timer);
    entry.timer = null;
  }

  function cancelLocal(taskId) {
    const entry = active.get(taskId);
    if (!entry) return false;
    entry.cancelled = true;
    stopHeartbeat(entry);
    try {
      if (entry.agent && entry.agent.inTurn?.()) entry.agent.interrupt("a2a-canceled");
    } catch (_) {}
    return true;
  }

  async function settle(task, leaseToken, { state, artifacts = [], error = null }) {
    const { response, payload } = await post(`/tasks/${encodeURIComponent(task.taskId)}/result`, {
      leaseToken,
      state: state.startsWith("TASK_STATE_") ? state : `TASK_STATE_${state}`,
      artifacts,
      error,
    });
    if (!response.ok) {
      log(`[a2a-listen] ${task.taskId} result rejected: http ${response.status} ${payload?.error || ""}`);
    }
    return payload;
  }

  async function runTask(task, leaseToken) {
    if (stopped) return;
    if (active.has(task.taskId)) return;
    const entry = { agent: null, leaseToken, timer: null, cancelled: false };
    active.set(task.taskId, entry);

    entry.timer = setInterval(async () => {
      if (entry.cancelled || stopped) return;
      try {
        const { response } = await post(`/tasks/${encodeURIComponent(task.taskId)}/heartbeat`, {
          leaseToken,
          leaseTtlMs: instance?.leaseTtlMs || 60_000,
        });
        if (!response.ok) {
          // Losing the lease means this turn can no longer settle the task.
          // Stop it instead of producing a second result later.
          entry.cancelled = true;
          stopHeartbeat(entry);
          try { if (entry.agent && entry.agent.inTurn?.()) entry.agent.interrupt("a2a-lease-lost"); } catch (_) {}
        }
      } catch (error) {
        log(`[a2a-listen] ${task.taskId} heartbeat failed: ${(error && error.message) || error}`);
      }
    }, heartbeatMs);
    if (typeof entry.timer.unref === "function") entry.timer.unref();

    let result = null;
    try {
      const text = latestText(task);
      if (!text) throw new Error("task has no user text");
      // New contexts get the Profile as it exists now; an already-bound
      // context still resolves from its session snapshot inside agent.chat.
      const effective = resolveA2AProfile(instance, {
        profile: config.profile || null,
        loadProfile: config.loadProfile,
      });
      const binding = await bindA2AContext(core, {
        instanceId,
        contextId: task.contextId,
        workspace: effective.workspace,
        profile: effective.profile,
      });
      if (entry.cancelled || stopped) return null;
      const instanceAgent = await core.agent.getOrCreate(binding.sessionId);
      entry.agent = instanceAgent;

      const onEvent = (event) => {
        if (!event || typeof event !== "object") return;
        if (event.type === "approval-request" && event.id != null) {
          try { core.interactions.approve(event.id, "deny"); } catch (_) {}
        }
        if (event.type === "ask-user-question" && event.id != null) {
          try { core.interactions.answerQuestions(event.id, []); } catch (_) {}
        }
        if (event.type === "plan-review" && event.id != null) {
          try { core.interactions.answerPlanReview(event.id, { approved: false }); } catch (_) {}
        }
      };

      result = await core.agent.chat(Object.assign({
        sessionId: binding.sessionId,
        messages: [{ role: "user", content: text }],
        inputSource: "a2a",
        stream: true,
        onEvent,
        profile: effective.profile,
        profileId: effective.profileId,
        profileSource: effective.profileSource,
        loops: effective.profile.loops,
        autonomy: effective.autonomy,
      }, chatOptions(effective.profile)));

      if (entry.cancelled || stopped) return null;
      const failed = (result && result.error) || (result && result.stopReason === "failed");
      if (failed) {
        const failure = typeof result.error === "object" ? result.error : errorBody(result.error || "turn failed");
        await settle(task, leaseToken, { state: "FAILED", error: failure, artifacts: [] });
      } else {
        const content = typeof result === "string" ? result : (result && result.content);
        await settle(task, leaseToken, { state: "COMPLETED", artifacts: artifactFor(content) });
      }
      return result;
    } catch (error) {
      if (!entry.cancelled && !stopped) {
        await settle(task, leaseToken, { state: "FAILED", error: errorBody(error) }).catch(() => {});
        log(`[a2a-listen] ${task.taskId} turn failed: ${(error && error.message) || error}`);
      }
      return null;
    } finally {
      stopHeartbeat(entry);
      active.delete(task.taskId);
    }
  }

  async function onSubmitted(task) {
    if (!task || !task.taskId || TERMINAL.has(task.state) || stopped) return;
    if (task.state !== "SUBMITTED" || active.has(task.taskId)) return;
    const claim = await post(`/tasks/${encodeURIComponent(task.taskId)}/claim`, {
      consumerId: `core-${process.pid}-${crypto.randomUUID()}`,
      leaseTtlMs: instance?.leaseTtlMs || 60_000,
    });
    if (!claim.response.ok) {
      if (claim.response.status !== 409) {
        log(`[a2a-listen] ${task.taskId} claim failed: http ${claim.response.status}`);
      }
      return;
    }
    const claimed = claim.payload && claim.payload.task;
    const leaseToken = claim.payload && claim.payload.leaseToken;
    if (!claimed || !leaseToken) return;
    await runTask(claimed, leaseToken);
  }

  function onEvent(event) {
    if (!event || !event.task) return;
    if (event.type === "task.canceled") {
      cancelLocal(event.task.taskId);
      return;
    }
    if (event.type === "task.submitted") {
      void onSubmitted(event.task).catch((error) => {
        log(`[a2a-listen] ${event.task.taskId} handle failed: ${(error && error.message) || error}`);
      });
    }
  }

  async function open() {
    while (!stopped) {
      abort = typeof AbortController === "function" ? new AbortController() : null;
      try {
        const response = await fetchImpl(`${base}/tasks/subscribe?since=${since}`, {
          method: "GET",
          headers: { Accept: "text/event-stream", "X-A2A-Service-Token": serviceToken },
          signal: abort ? abort.signal : undefined,
        });
        if (!response.ok || !response.body) throw new Error(`http ${response.status}`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let carry = "";
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          const parsed = parseSseChunk(decoder.decode(value, { stream: true }), carry);
          carry = parsed.carry;
          for (const frame of parsed.frames) {
            let payload;
            try { payload = JSON.parse(frame); } catch (_) { continue; }
            if (!payload || !Number.isFinite(Number(payload.seq))) continue;
            const seq = Number(payload.seq);
            if (seq <= since) continue;
            since = seq;
            try { onEvent(payload); } catch (error) {
              log(`[a2a-listen] event handler failed: ${(error && error.message) || error}`);
            }
          }
        }
      } catch (error) {
        if (!stopped && error && error.name !== "AbortError") {
          log(`[a2a-listen] ${instanceId}: ${(error && error.message) || error}`);
        }
      }
      if (stopped) break;
      await new Promise((resolve) => schedule(resolve, 1000));
    }
  }

  const listener = {
    key,
    instanceId,
    resolved,
    state: "idle",
    start() {
      if (!listener._started) {
        listener._started = true;
        listener.state = "connecting";
        void open().catch((error) => log(`[a2a-listen] fatal: ${(error && error.message) || error}`));
      }
      return listener;
    },
    stop() {
      stopped = true;
      if (abort) abort.abort();
      for (const [taskId, entry] of active) {
        cancelLocal(taskId);
        stopHeartbeat(entry);
      }
      active.clear();
      registry.delete(key);
      listener.state = "stopped";
    },
    _started: false,
  };
  registry.set(key, listener);
  return listener.start();
}

/**
 * Read user/a2a.json and attach every enabled instance whose endpoint is
 * reachable in principle. A broken instance is skipped with a log line; it
 * must never prevent the host or other instances from starting.
 */
export function attachAll(core, {
  config = null,
  configFile = null,
  serviceToken = null,
  log = (line) => console.log(line),
  ...rest
} = {}) {
  const loaded = config || loadA2AConfig({ file: configFile || undefined });
  const enabled = (loaded.instances || []).filter((instance) => instance.enabled);
  if (!enabled.length) return [];
  const token = serviceToken || readA2AServiceToken() || ensureA2AServiceToken();
  const listeners = [];
  for (const instance of enabled) {
    const endpoint = String(instance.baseUrl || `http://${instance.host}:${instance.port}`).replace(/\/+$/, "");
    if (!endpoint || endpoint.endsWith(":0")) {
      log(`[a2a] instance ${instance.id} has no fixed endpoint; core cannot attach`);
      continue;
    }
    try {
      listeners.push(attach(core, {
        endpoint,
        instance,
        instanceId: instance.id,
        serviceToken: token,
        log,
        ...rest,
      }));
      log(`[a2a] attached core to ${endpoint} (${instance.id})`);
    } catch (error) {
      if (error instanceof A2AProfileError) {
        log(`[a2a] instance ${instance.id} rejected: ${error.message}`);
      } else {
        log(`[a2a] instance ${instance.id} attach failed: ${(error && error.message) || error}`);
      }
    }
  }
  return listeners;
}

export function stopAllA2AListeners() {
  for (const listener of [...registry.values()]) listener.stop();
}

export default { attach, attachAll, stopAllA2AListeners, latestText, artifactFor };
