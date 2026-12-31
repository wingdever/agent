"use strict";

// The single interaction area: one router (held by human or agent) and every
// worker meet here. It is a UI concept, not a persisted entity: the mutable
// holder and the governance session binding live in user/router.json, while
// work itself lives in the router_* tables.

import config from "./../config/index.js";
import codebuddyService from "../../lib/codebuddy-service/mode.js";

const HOLDERS = new Set(["agent", "human"]);

export class RouterService {
  constructor(core, deps = {}) {
    this.core = core;
    this.store = core.store;
    this._now = deps.now || (() => new Date());
    this._read = deps.readRouter || config.readRouterRaw;
    this._write = deps.writeRouter || config.writeRouterState;
    this._service = deps.service || codebuddyService;
  }

  async _workers() {
    const endpoint = this._service.serviceEndpoint();
    const bridgeToken = this._service.serviceToken();
    const instances = await this._service.listInstances();
    return instances.map((worker) => ({
      id: worker.id,
      type: worker.type || "codebuddy",
      workspace_id: Number(worker.workspace_id || 0),
      instance: Number(worker.instance || 0),
      workspace: worker.workspace || "",
      name: worker.name || worker.id,
      description: worker.description || "",
      command: worker.command || "",
      args: (worker.args || []).slice(),
      endpoint,
      host: "127.0.0.1",
      bridgePort: 0,
      user: "",
      bridgeToken: bridgeToken || "",
    }));
  }

  // The public RPC surface never carries the service bearer token. It is used
  // here only for the one-shot health probe, which stays inside the main process.
  async listWorkers() {
    const workers = await this._workers();
    let online = false;
    try { online = await this._service.health(); } catch (_) { online = false; }
    return workers.map(({ bridgeToken, ...worker }) => ({
      ...worker,
      bridge: { online },
    }));
  }

  async workerById(workerId) {
    const workers = await this._workers();
    if (!workers.length) return null;
    if (workerId == null) return workers[0];
    const wanted = String(workerId);
    return workers.find((worker) => worker.id === wanted || worker.instance === wanted) || null;
  }

  // Instances are numbered within a workspace, so callers address one with
  // the pair (workspace_id, instance) rather than a global id.
  async workerByKey({ workspace_id, instance, type = "codebuddy" } = {}) {
    const ws = Number(workspace_id);
    const n = Number(instance);
    if (!Number.isSafeInteger(ws) || !Number.isSafeInteger(n)) return null;
    const workers = await this._workers();
    return workers.find((worker) => worker.type === type && worker.workspace_id === ws && worker.instance === n) || null;
  }

  async createInstance(spec = {}) {
    return this._service.createInstance(spec);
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
    const tasks = await this.store.run("router.task.list");
    return Promise.all(tasks.map(async (task) => ({
      ...task,
      assignments: await this.store.run("router.assignment.list", { taskId: task.taskId }),
    })));
  }

  async review(reportId, reviewedBy) {
    return this.store.run("router.report.review", {
      reportId,
      reviewedBy,
      now: this._now().toISOString(),
    });
  }

  async continueTask(taskId, prompt, description) {
    return this.core.router.continueTask({
      actor: "human",
      taskId,
      prompt,
      description,
    });
  }

  async closeTask(taskId) {
    return this.core.router.closeTask(taskId);
  }
}

const __exports = { RouterService, HOLDERS };
export { HOLDERS };
export default __exports;
