"use strict";

// Router domain runtime. There is one interaction area: Tasks, their external
// workers and both router holders live in it. An Assignment binds a Task to one
// worker instance; a Report is the worker's structured result. The worker lives
// in a separate bridge process, so the router never spawns a worker itself: it
// POSTs assignments to a bridge and receives Reports over SSE. Delivery is
// decided by the current router_holder at report time.

import crypto from "node:crypto";
import { createBridgeClient } from "./bridge-client.js";
import { createBridgeManager } from "./bridge-manager.js";
import config from "./../config/index.js";
import { fallbackReport } from "../../lib/worker-driver/fallback.js";
import { normalizeCwd, outboundCwd } from "./cwd.js";

const REPORT_INPUT_SOURCE = "router-report";

function settlementText(workerId, report, meta = {}) {
  const lines = [`Router worker ${workerId} finished with status ${report.status}.`];
  lines.push("Its report:");
  lines.push(report.summary || "The worker left no summary.");
  if (report.resumed) lines.push("The worker session was resumed.");
  if (report.sessionReplaced) lines.push("The previous worker session was unavailable; a new session was started.");
  if (meta.taskId != null) {
    lines.push(`Task ${meta.taskId} · Assignment ${meta.assignmentId}.`);
    lines.push(`To continue on the same worker session, call router_continue with task_id=${meta.taskId}.`);
  }
  return lines.join("\n");
}

export class RouterRuntime {
  constructor(core, deps = {}) {
    this.core = core;
    this.store = core.store;
    this.active = new Map(); // assignmentId -> { taskId, spec, workerId, instanceName, reported, promise }
    this._starting = new Set(); // taskId currently between guard and active registration
    this._bridges = new Map(); // endpoint -> { client, controller, promise, lastSeq }
    this._healthClients = new Map(); // endpoint -> lightweight client for one-shot health probes
    this._subscribers = new Set(); // router.subscribe listeners for progress/report/chat frames
    this._chatSessions = new Map(); // sessionId -> { client, workerId }
    this.bridgeManager = deps.bridgeManager || createBridgeManager();
    this._deps = {
      now: deps.now || (() => new Date()),
      logger: deps.logger || console,
      createBridgeClient: deps.createBridgeClient || createBridgeClient,
      bridgeManager: this.bridgeManager,
      resumeParent: deps.resumeParent || ((coreRef, ctx) => coreRef.agent.chat(ctx)),
    };
  }

  hasActiveAssignments(workerId) {
    for (const record of this.active.values()) {
      if (workerId == null || record.workerId === workerId) return true;
    }
    return false;
  }

  async bridgeStart() {
    return this.bridgeManager.start();
  }

  async bridgeStop() {
    if (this.hasActiveAssignments(null)) {
      throw new Error("active assignments exist; cancel them before stopping the bridge");
    }
    return this.bridgeManager.stop();
  }

  // Health probes use their own cached clients: ensureBridge() also starts the
  // SSE watch loop, which would make an offline worker spam retry warnings just
  // because the UI asked whether it is online.
  async bridgeHealth(worker) {
    const endpoint = worker && worker.endpoint;
    if (!endpoint) return false;
    let client = this._healthClients.get(endpoint);
    if (!client) {
      client = this._deps.createBridgeClient({
        endpoint,
        token: worker.bridgeToken || config.readBridgeToken(),
        log: () => {},
      });
      this._healthClients.set(endpoint, client);
    }
    return client.healthStatus();
  }

  async ensureBridge(worker) {
    const endpoint = worker.endpoint;
    if (!endpoint) throw new Error(`worker "${worker.id}" has no bridge endpoint`);
    const cached = this._bridges.get(endpoint);
    if (cached) return cached;

    const client = this._deps.createBridgeClient({
      endpoint,
      token: worker.bridgeToken || config.readBridgeToken(),
      log: (...parts) => this._deps.logger.warn?.("[bridge]", ...parts),
    });
    const controller = new AbortController();
    const entry = { client, controller, lastSeq: null, promise: null };
    entry.promise = this._watchBridge(entry);
    this._bridges.set(endpoint, entry);
    return entry;
  }

  async _watchBridge(entry) {
    const { client, controller } = entry;
    while (!controller.signal.aborted) {
      try {
        await client.subscribe({
          since: entry.lastSeq == null ? 0 : entry.lastSeq,
          signal: controller.signal,
          onFrame: async (frame) => {
            if (!frame) return;
            if (frame.type === "report" && frame.assignmentId != null) {
              await this.onReport(Number(frame.assignmentId), frame.report || {});
              if (Number.isFinite(frame.seq)) entry.lastSeq = frame.seq;
            }
            if (frame.type === "progress" && frame.assignmentId != null) {
              this._emit({ type: "progress", assignmentId: Number(frame.assignmentId), update: frame.update || {} });
            }
            if ((frame.type === "chat" || frame.type === "chat_end") && frame.sessionId != null) {
              this._emit({ type: frame.type, sessionId: frame.sessionId, update: frame.update || null, stopReason: frame.stopReason || null });
            }
          },
        });
      } catch (err) {
        if (controller.signal.aborted) break;
        this._deps.logger.warn?.("[router] bridge subscribe failed:", (err && err.message) || err);
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  async dispatch(spec = {}) {
    const prompt = spec.prompt;
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw new Error("router_dispatch requires a non-empty prompt");
    }
    const pages = this.core.routerService;
    if (!pages) throw new Error("router state is unavailable");
    // The agent route is gated by the holder; a human may dispatch regardless
    // of who currently holds the router role.
    if (spec.actor === "agent" && pages.holderOf() !== "agent") {
      throw new Error("router dispatch is paused: human holds the router role");
    }
    const worker = spec.workspace_id != null || spec.instance != null
      ? pages.workerByKey({ workspace_id: spec.workspace_id, instance: spec.instance })
      : pages.workerById(spec.workerId);
    if (!worker) throw new Error("unknown worker instance; create one from a workspace first");
    const cwd = normalizeCwd(spec.cwd);
    const bridge = await this.ensureBridge(worker);

    const now = this._deps.now().toISOString();
    const created = await this.store.run("router.task.create", {
      title: spec.description || "router task",
      prompt,
      cwd,
      workerId: worker.id,
      now,
    });

    const instanceName = `${worker.id}-${created.taskId}`;
    const record = {
      assignmentId: created.assignmentId,
      taskId: created.taskId,
      spec,
      workerId: worker.id,
      instanceName,
      sessionKey: `task:${created.taskId}`,
      reported: false,
      bridge,
    };
    this.active.set(created.assignmentId, record);

    // `host` is resolved here, against the router's own default directory.
    // `remote` stays untouched so the bridge resolves it on the worker host.
    const payloadCwd = outboundCwd(cwd, { base: spec.defaultCwd || process.cwd() });

    const promise = bridge.client.postAssignment({
      assignmentId: created.assignmentId,
      prompt,
      cwd: payloadCwd,
      workspace_id: worker.workspace_id,
      instance: worker.instance,
      sessionKey: record.sessionKey,
      resumeSessionId: null,
    }).catch((err) => {
      if (!record.reported) {
        return this.onReport(created.assignmentId, fallbackReport(null, err));
      }
    });
    record.promise = promise;

    return { taskId: created.taskId, assignmentId: created.assignmentId, worker: instanceName, sessionKey: record.sessionKey };
  }

  async continueTask(spec = {}) {
    const prompt = spec.prompt;
    if (typeof prompt !== "string" || !prompt.trim()) {
      throw new Error("router_continue requires a non-empty prompt");
    }
    const taskId = Number(spec.taskId);
    if (!Number.isSafeInteger(taskId) || taskId <= 0) throw new Error("router_continue requires a valid task_id");
    const pages = this.core.routerService;
    if (!pages) throw new Error("router state is unavailable");
    if (spec.actor === "agent" && pages.holderOf() !== "agent") {
      throw new Error("router dispatch is paused: human holds the router role");
    }

    const task = await this.store.run("router.task.get", { taskId });
    if (!task) throw new Error(`router task not found: ${taskId}`);
    if (task.status === "ended") throw new Error(`router task is closed: ${taskId}`);
    const active = [...this.active.values()].find((record) => record.taskId === taskId && !record.reported);
    if (active) throw new Error(`router task already has an active assignment: ${active.assignmentId}`);

    const worker = pages.workerById(spec.workerId || task.workerId);
    if (!worker) throw new Error("unknown worker: " + (spec.workerId || task.workerId || "default"));
    if (task.workerId && worker.id !== task.workerId) {
      throw new Error(`router task ${taskId} belongs to worker ${task.workerId}, not ${worker.id}`);
    }
    const bridge = await this.ensureBridge(worker);

    const now = this._deps.now().toISOString();
    const created = await this.store.run("router.assignment.create", {
      taskId,
      workerId: worker.id,
      now,
    });
    const instanceName = `${worker.id}-${taskId}`;
    const sessionKey = `task:${taskId}`;
    const record = {
      assignmentId: created.assignmentId,
      taskId,
      spec,
      workerId: worker.id,
      instanceName,
      sessionKey,
      reported: false,
      bridge,
    };
    this.active.set(created.assignmentId, record);

    const payloadCwd = task.cwd
      ? outboundCwd(task.cwd, { base: spec.defaultCwd || process.cwd() })
      : null;
    const promise = bridge.client.postAssignment({
      assignmentId: created.assignmentId,
      prompt,
      cwd: payloadCwd,
      workspace_id: worker.workspace_id,
      instance: worker.instance,
      sessionKey,
      resumeSessionId: task.acpSessionId || null,
    }).catch((err) => {
      if (!record.reported) {
        return this.onReport(created.assignmentId, fallbackReport(null, err));
      }
    });
    record.promise = promise;

    return { taskId, assignmentId: created.assignmentId, worker: instanceName, sessionKey };
  }

  async closeTask(taskId) {
    const id = Number(taskId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("router_task_close requires a valid task_id");
    const active = [...this.active.values()].find((record) => record.taskId === id && !record.reported);
    if (active) throw new Error(`router task still has an active assignment: ${active.assignmentId}`);
    if (this._starting.has(id)) throw new Error(`router task is starting an assignment: ${id}`);

    const task = await this.store.run("router.task.get", { taskId: id });
    if (!task) throw new Error(`router task not found: ${id}`);
    if (task.workerId && this.core.routerService) {
      try {
        const worker = this.core.routerService.workerById(task.workerId);
        if (worker) {
          const bridge = await this.ensureBridge(worker);
          await bridge.client.closeTaskSession(`task:${id}`);
        }
      } catch (err) {
        // The Task database state is authoritative; a bridge that is already
        // gone must not block closing it.
        this._deps.logger.warn?.("[router] close task session failed:", (err && err.message) || err);
      }
    }

    return this.store.run("router.task.close", {
      taskId: id,
      now: this._deps.now().toISOString(),
    });
  }

  _emit(frame) {
    for (const listener of this._subscribers) {
      try { listener(frame); } catch (_) { /* observers never break the bridge loop */ }
    }
  }

  subscribe(listener) {
    this._subscribers.add(listener);
    return () => this._subscribers.delete(listener);
  }

  async cancel(assignmentId) {
    const record = this.active.get(Number(assignmentId));
    if (!record || record.reported) return { ok: false, error: "assignment not running" };
    try {
      await record.bridge.client.cancel(record.assignmentId);
      return { ok: true, aborted: true };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  }

  // --- direct human↔worker chat (parallel to task delegation) ---
  // A chat session is bound to the worker that opened it. It is independent of
  // router_holder: a human may chat at any time, and chat frames never enter
  // the agent governance session.

  async chatOpen(spec = {}) {
    const pages = this.core.routerService;
    if (!pages) throw new Error("router state is unavailable");
    const worker = pages.workerByKey({ workspace_id: spec.workspace_id, instance: spec.instance });
    if (!worker) throw new Error("unknown worker instance; create one from a workspace first");
    const cwd = normalizeCwd(spec.cwd);
    const bridge = await this.ensureBridge(worker);
    const payloadCwd = outboundCwd(cwd, { base: spec.defaultCwd || process.cwd() });
    const opened = await bridge.client.openSession({
      cwd: payloadCwd,
      workspace_id: worker.workspace_id,
      instance: worker.instance,
    });
    this._chatSessions.set(opened.sessionId, { client: bridge.client, workerId: worker.id });
    return {
      sessionId: opened.sessionId,
      workspace_id: worker.workspace_id,
      instance: worker.instance,
      workerId: worker.id,
      cwd: cwd ? { path: opened.cwd || cwd.path, machine: cwd.machine } : null,
    };
  }

  async chatPrompt(sessionId, text) {
    const entry = this._chatSessions.get(sessionId);
    if (!entry) throw new Error("chat session not found: " + sessionId);
    return entry.client.promptSession(sessionId, text);
  }

  async chatClose(sessionId) {
    const entry = this._chatSessions.get(sessionId);
    if (!entry) return { ok: false, error: "chat session not found" };
    try { await entry.client.closeSession(sessionId); }
    finally { this._chatSessions.delete(sessionId); }
    return { ok: true, closed: true };
  }

  async onReport(assignmentId, report) {
    const record = this.active.get(assignmentId);
    if (!record || record.reported) return { ok: true, duplicate: true };
    // A report can arrive twice (SSE replay, bridge retry) or a settlement can
    // be retried after a partial write. Serialize per Assignment and make the
    // repository upsert idempotent; only then mark it reported.
    if (record.settling) return record.settling;
    const settling = (async () => {
      const now = this._deps.now().toISOString();
      const status = String(report.status || "failed");
      const summary = String(report.summary || "");
      const settled = await this.store.run("router.report.settle", {
        assignmentId,
        status,
        summary,
        acpSessionId: report.acpSessionId || null,
        now,
      });
      if (!settled || !settled.assignment) return { ok: false, ignored: true };

      record.reported = true;
      record.report = report;
      await this._emitPageEvent(record, report);
      try {
        await this._deliver(record, settlementText(record.instanceName, report, {
          taskId: record.taskId,
          assignmentId: record.assignmentId,
        }));
      } catch (err) {
        this._deps.logger.warn?.("[router] report delivery failed:", (err && err.message) || err);
      }
      this._emit({ type: "report", assignmentId: Number(assignmentId), report });
      this.active.delete(assignmentId);
      return { ok: true, duplicate: !settled.created };
    })();
    record.settling = settling;
    try {
      return await settling;
    } finally {
      record.settling = null;
    }
  }

  _emitPageEvent(record, report) {
    const sink = record.spec.onEvent || record.spec.parentOnEvent;
    if (typeof sink !== "function") return;
    try {
      sink({
        type: "page:report",
        taskId: record.taskId,
        assignmentId: record.assignmentId,
        report,
      });
    } catch (_) { /* observers never break settlement */ }
  }

  async _deliver(record, text) {
    const pages = this.core.routerService;
    if (!pages) return;
    const state = pages.state();
    if (state.router_holder !== "agent") return;
    const sessionId = state.governance_session_id;
    if (sessionId == null) return;
    const live = this.core.agent && this.core.agent.get ? this.core.agent.get(Number(sessionId)) : null;
    if (live && live.inTurn()) {
      live.enqueue({ id: crypto.randomUUID(), content: text, source: REPORT_INPUT_SOURCE }, "next-step");
      return;
    }
    const parent = await this.store.run("session.get", { id: Number(sessionId) });
    if (!parent || parent.deleted_at) {
      this._deps.logger.warn?.("[router] report delivery dropped: governance session unavailable");
      return;
    }
    await this._deps.resumeParent(this.core, {
      messages: [{ role: "user", content: text }],
      sessionId: Number(sessionId),
      onEvent: (event) => {
        try { if (record.spec.parentOnEvent) record.spec.parentOnEvent(event); } catch (_) {}
      },
      toolNames: record.spec.parentChatCtx && record.spec.parentChatCtx.toolNames,
      model: record.spec.parentChatCtx && record.spec.parentChatCtx.model,
      effort: record.spec.parentChatCtx && record.spec.parentChatCtx.effort,
      stream: record.spec.parentChatCtx && record.spec.parentChatCtx.stream,
      references: [],
      inputSource: REPORT_INPUT_SOURCE,
    });
  }

  async drain() {
    await Promise.all([...this.active.values()].map((record) => record.promise));
  }

  async dispose() {
    for (const entry of this._bridges.values()) {
      entry.controller.abort();
      if (entry.promise) await entry.promise.catch(() => {});
    }
    for (const record of this.active.values()) {
      try { await record.bridge.client.cancel(record.assignmentId); } catch (_) {}
    }
    for (const sessionId of [...this._chatSessions.keys()]) {
      try { await this.chatClose(sessionId); } catch (_) {}
    }
    await this.drain();
  }
}

const __exports = { RouterRuntime, REPORT_INPUT_SOURCE, settlementText, fallbackReport };
export { REPORT_INPUT_SOURCE, settlementText, fallbackReport };
export default __exports;
