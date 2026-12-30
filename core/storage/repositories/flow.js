"use strict";

// Flow repository: user-edited node graphs, runs, and per-node run records.
// `definition` is a JSON document stored verbatim; the runtime validates it on
// save and walks it on run (docs/flow/flow.md).
class FlowRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  listFlows() {
    return this.db.prepare("SELECT id, name, description, created_at, updated_at FROM flows ORDER BY updated_at DESC").all();
  }

  getFlow({ id }) {
    return this.store._get("flows", id);
  }

  createFlow(data) {
    return this.store._create("flows", data, ["name", "description", "definition"]);
  }

  updateFlow({ id, ...d }) {
    return this.store._update("flows", id, d, ["name", "description", "definition"]);
  }

  deleteFlow({ id }) {
    return this.store._delete("flows", id);
  }

  createFlowRun({ flow_id, session_id, input }) {
    return this.store._create("flow_runs", { flow_id, session_id, input, status: "running" }, ["flow_id", "session_id", "input", "status"]);
  }

  finishFlowRun({ id, status, output, error }) {
    return this.store._update("flow_runs", id, { status, output, error }, ["status", "output", "error"]);
  }

  listFlowRuns({ flow_id }) {
    return this.db.prepare("SELECT * FROM flow_runs WHERE flow_id=$1 ORDER BY created_at DESC, id DESC").all(flow_id);
  }

  getFlowRun({ id }) {
    return this.store._get("flow_runs", id);
  }

  async addFlowNodeRun(data) {
    return this.store._create(
      "flow_node_runs",
      data,
      ["run_id", "node_id", "node_type", "seq", "status", "input", "output", "error"],
    );
  }

  listFlowNodeRuns({ run_id }) {
    return this.db.prepare("SELECT * FROM flow_node_runs WHERE run_id=$1 ORDER BY id ASC").all(run_id);
  }
}

const __exports = { FlowRepository };
export { FlowRepository };
export default __exports;
