"use strict";

// The single interaction area: one router (held by human or agent) and every
// worker meet here. It is a UI concept, not a persisted entity: the mutable
// holder and the governance session binding live in user/router.json, while
// work itself lives in the router_* tables.

import config from "./../config/index.js";

const HOLDERS = new Set(["agent", "human"]);

export class PageService {
  constructor(core, deps = {}) {
    this.core = core;
    this.store = core.store;
    this._now = deps.now || (() => new Date());
    this._read = deps.readRouter || config.readRouterRaw;
    this._write = deps.writeRouter || config.writeRouterState;
    this._readWorkers = deps.readWorkers || config.readWorkersRaw;
  }

  listWorkers() {
    return this._readWorkers().map((worker) => ({
      id: worker.id,
      type: worker.type,
      instance: worker.instance,
      name: worker.name,
      description: worker.description,
      command: worker.command,
      args: (worker.args || []).slice(),
      endpoint: worker.endpoint || "",
      bridgePort: Number(worker.bridgePort || 0),
      user: worker.user || "",
      bridgeToken: worker.bridgeToken || "",
    }));
  }

  workerById(workerId) {
    const workers = this.listWorkers();
    if (!workers.length) return null;
    if (workerId == null) return workers[0];
    const wanted = String(workerId);
    return workers.find((worker) => worker.id === wanted || worker.instance === wanted) || null;
  }

  state() {
    return this._read();
  }

  view() {
    const state = this.state();
    return {
      title: "路由",
      router_holder: state.router_holder,
      governance_session_id: state.governance_session_id,
    };
  }

  holderOf() {
    return this.state().router_holder;
  }

  bindSession(sessionId) {
    const id = sessionId == null ? null : Number(sessionId);
    if (id != null && !Number.isSafeInteger(id)) throw new Error("invalid governance session id");
    return this.viewFromState(this._write({ governance_session_id: id }));
  }

  viewFromState(state) {
    return {
      title: "路由",
      router_holder: state.router_holder,
      governance_session_id: state.governance_session_id,
    };
  }

  setHolder(holder) {
    if (!HOLDERS.has(holder)) throw new Error("router_holder must be agent or human");
    const state = this._write({ router_holder: holder });
    const sessionId = state.governance_session_id;
    const agent = sessionId != null && this.core.agent && this.core.agent.get
      ? this.core.agent.get(sessionId)
      : null;
    if (agent && holder === "human") agent.requestPause();
    if (agent && holder === "agent") {
      // Mirror turn.resume: a restored pause needs its loop restarted, a live
      // pause only needs the waiting loop released.
      const continuing = agent.pause && agent.pause.continueAt;
      if (agent.resumeTurn() && continuing && typeof this.core.agent.resumeTurn === "function") {
        agent.resumeTurnLoop = this.core.agent.resumeTurn(agent);
      }
    }
    return this.viewFromState(state);
  }

  async tasksOf() {
    const rows = await this.store.db.prepare(
      `SELECT t.id AS task_id, t.title, t.prompt, t.cwd, t.status AS task_status,
              a.id AS assignment_id, a.status AS assignment_status, a.worker_id, a.stop_reason,
              r.id AS report_id, r.status AS report_status, r.summary, r.reviewed_at, r.reviewed_by
       FROM router_tasks t
       LEFT JOIN router_assignments a ON a.task_id = t.id
       LEFT JOIN router_reports r ON r.assignment_id = a.id
       ORDER BY t.id DESC, a.id DESC`,
    ).all();
    return rows.map((row) => ({
      taskId: row.task_id,
      title: row.title,
      prompt: row.prompt,
      cwd: row.cwd,
      taskStatus: row.task_status,
      assignmentId: row.assignment_id,
      assignmentStatus: row.assignment_status,
      workerId: row.worker_id,
      stopReason: row.stop_reason,
      reportId: row.report_id,
      reportStatus: row.report_status,
      summary: row.summary,
      reviewedAt: row.reviewed_at,
      reviewedBy: row.reviewed_by,
    }));
  }

  async review(reportId, reviewedBy) {
    const id = Number(reportId);
    const row = await this.store.db.prepare("SELECT id FROM router_reports WHERE id=$1").get(id);
    if (!row) throw new Error("report not found: " + reportId);
    const stamp = this._now().toISOString();
    const who = String(reviewedBy || "human");
    await this.store.db.prepare(
      "UPDATE router_reports SET reviewed_at=$2, reviewed_by=$3 WHERE id=$1",
    ).run(id, stamp, who);
    return { reportId: id, reviewedAt: stamp, reviewedBy: who };
  }
}

const __exports = { PageService, HOLDERS };
export { HOLDERS };
export default __exports;
