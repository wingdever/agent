"use strict";

// Router domain runtime. There is one interaction area: Tasks, their external
// workers and both router holders live in it. An Assignment binds a Task to one
// worker instance; a Report is the worker's structured result. The worker lives
// in a separate bridge process, so the router never spawns a worker itself: it
// POSTs assignments to a bridge and receives Reports over SSE. Delivery is
// decided by the current router_holder at report time.

import crypto from "node:crypto";
import path from "node:path";
import { createBridgeClient } from "./bridge-client.js";
import config from "./../config/index.js";
import { fallbackReport } from "../../lib/worker-driver/fallback.js";

const REPORT_INPUT_SOURCE = "router-report";

function settlementText(workerId, report) {
  const lines = [`Router worker ${workerId} finished with status ${report.status}.`];
  lines.push("Its report:");
  lines.push(report.summary || "The worker left no summary.");
  return lines.join("\n");
}

export class RouterRuntime {
  constructor(core, deps = {}) {
    this.core = core;
    this.store = core.store;
    this.active = new Map(); // assignmentId -> { taskId, spec, workerId, instanceName, reported, promise }
    this._bridges = new Map(); // endpoint -> { client, controller, promise, lastSeq }
    this._subscribers = new Set(); // page.subscribe listeners for progress/report/chat frames
    this._chatSessions = new Map(); // sessionId -> { client, workerId }
    this._deps = {
      now: deps.now || (() => new Date()),
      logger: deps.logger || console,
      createBridgeClient: deps.createBridgeClient || createBridgeClient,
      resumeParent: deps.resumeParent || ((coreRef, ctx) => coreRef.agent.chat(ctx)),
    };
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
              if (Number.isFinite(frame.seq)) entry.lastSeq = frame.seq;
              await this.onReport(Number(frame.assignmentId), frame.report || {});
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
    const pages = this.core.pages;
    if (!pages) throw new Error("router state is unavailable");
    // The agent route is gated by the holder; a human may dispatch regardless
    // of who currently holds the router role.
    if (spec.actor === "agent" && pages.holderOf() !== "agent") {
      throw new Error("router dispatch is paused: human holds the router role");
    }
    const worker = pages.workerById(spec.workerId);
    if (!worker) throw new Error("unknown worker: " + (spec.workerId || "default"));
    const bridge = await this.ensureBridge(worker);

    const now = this._deps.now().toISOString();
    const created = await this.store._serial(async () => {
      const taskId = await this.store._nextId("router_tasks");
      const assignmentId = await this.store._nextId("router_assignments");
      await this.store.db.prepare(
        `INSERT INTO router_tasks (id, title, prompt, cwd, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 'open', $5, $6)`,
      ).run(taskId, spec.description || "router task", prompt, spec.cwd || null, now, now);
      await this.store.db.prepare(
        `INSERT INTO router_assignments (id, task_id, status, worker_id, created_at)
         VALUES ($1, $2, 'pending', $3, $4)`,
      ).run(assignmentId, taskId, worker.id, now);
      return { taskId, assignmentId };
    });

    const instanceName = `${worker.id}-${created.taskId}`;
    const record = {
      assignmentId: created.assignmentId,
      taskId: created.taskId,
      spec,
      workerId: worker.id,
      instanceName,
      reported: false,
      bridge,
    };
    this.active.set(created.assignmentId, record);

    const cwd = spec.cwd
      ? path.resolve(spec.defaultCwd || process.cwd(), spec.cwd)
      : (spec.defaultCwd || process.cwd());

    const promise = bridge.client.postAssignment({
      assignmentId: created.assignmentId,
      prompt,
      cwd,
    }).catch((err) => {
      if (!record.reported) {
        return this.onReport(created.assignmentId, fallbackReport(null, err));
      }
    });
    record.promise = promise;

    return { taskId: created.taskId, assignmentId: created.assignmentId, worker: instanceName };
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
    const pages = this.core.pages;
    if (!pages) throw new Error("router state is unavailable");
    const worker = pages.workerById(spec.workerId);
    if (!worker) throw new Error("unknown worker: " + (spec.workerId || "default"));
    const bridge = await this.ensureBridge(worker);
    const opened = await bridge.client.openSession({ cwd: spec.cwd || null });
    this._chatSessions.set(opened.sessionId, { client: bridge.client, workerId: worker.id });
    return { sessionId: opened.sessionId, workerId: worker.id, cwd: opened.cwd };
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
    if (!record || record.reported) return { ok: true };
    record.reported = true;
    record.report = report;
    const now = this._deps.now().toISOString();
    await this.store.db.prepare(
      `INSERT INTO router_reports (assignment_id, status, summary, created_at) VALUES ($1, $2, $3, $4)`,
    ).run(assignmentId, report.status, report.summary || "", now);
    await this.store.db.prepare(
      `UPDATE router_assignments SET status='ended', stop_reason=$2, ended_at=$3 WHERE id=$1`,
    ).run(assignmentId, report.status, now);
    await this.store.db.prepare(
      `UPDATE router_tasks SET status='ended', updated_at=$2 WHERE id=$1`,
    ).run(record.taskId, now);
    await this._emitPageEvent(record, report);
    await this._deliver(record, settlementText(record.instanceName, report));
    this._emit({ type: "report", assignmentId: Number(assignmentId), report });
    this.active.delete(assignmentId);
    return { ok: true };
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
    const pages = this.core.pages;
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
