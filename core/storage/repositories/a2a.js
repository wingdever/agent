"use strict";

import { utcTimestamp as _utcTimestamp, parseJson as _j } from "../codec.js";

// A2A protocol domain: instances, contexts, tasks and messages. Task and
// message rows are whole snapshots; task mutations use revision CAS.
class A2ARepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  _serial(task) {
    return this.store._serial(task);
  }

  async createA2AInstance(data) {
    return this.store._create("a2a_instances", {
      ...data,
      skills: JSON.stringify(data.skills || []),
    }, ["instance_id", "name", "description", "version", "workspace_id", "skills", "token_env", "approval_policy", "enabled"])
      .then((row) => this._mapA2AInstance(row));
  }

  async getA2AInstance({ instance_id }) {
    return this._mapA2AInstance(await this.db.prepare("SELECT * FROM a2a_instances WHERE instance_id=$1").get(instance_id));
  }

  async listA2AInstances() {
    const rows = await this.db.prepare("SELECT * FROM a2a_instances ORDER BY instance_id").all();
    return rows.map((row) => this._mapA2AInstance(row));
  }

  async getA2AContext({ context_id }) {
    return this._mapA2AContext(await this.db.prepare("SELECT * FROM a2a_contexts WHERE context_id=$1").get(context_id));
  }

  async createA2AContext({ context_id, instance_id, session_id }) {
    return this.store._create("a2a_contexts", { context_id, instance_id, session_id }, ["context_id", "instance_id", "session_id"])
      .then((row) => this._mapA2AContext(row));
  }

  async getOrCreateA2AContext({ context_id, instance_id, session_id }) {
    const existing = await this.getA2AContext({ context_id });
    if (existing) return existing;
    return this.createA2AContext({ context_id, instance_id, session_id });
  }

  async createA2ATask(data) {
    return this._serial(async () => {
      const id = data.id != null ? data.id : await this.store._nextId("a2a_tasks");
      const cols = ["id", "task_id", "context_id", "session_id", "instance_id", "skill", "state", "input", "artifacts", "last_message_id"];
      const vals = [
        id,
        data.task_id,
        data.context_id,
        data.session_id,
        data.instance_id,
        data.skill || "chat",
        data.state || "TASK_STATE_SUBMITTED",
        JSON.stringify(data.input || {}),
        JSON.stringify(data.artifacts || []),
        data.last_message_id || null,
      ];
      await this.store._insertRow("a2a_tasks", cols, vals);
      return this._mapA2ATask(await this.db.prepare("SELECT * FROM a2a_tasks WHERE task_id=$1").get(data.task_id));
    });
  }

  async getA2ATask({ task_id }) {
    return this._mapA2ATask(await this.db.prepare("SELECT * FROM a2a_tasks WHERE task_id=$1").get(task_id));
  }

  async listA2ATasks({ context_id, instance_id, state } = {}) {
    const clauses = [];
    const params = [];
    if (context_id != null) { clauses.push(`context_id=$${params.length + 1}`); params.push(context_id); }
    if (instance_id != null) { clauses.push(`instance_id=$${params.length + 1}`); params.push(instance_id); }
    if (state != null) { clauses.push(`state=$${params.length + 1}`); params.push(state); }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = await this.db.prepare(`SELECT * FROM a2a_tasks${where} ORDER BY created_at DESC`).all(...params);
    return rows.map((row) => this._mapA2ATask(row));
  }

  // Compare-and-set by revision. Returns the current row even on failure so
  // callers can report the actual revision.
  async casA2ATask({ task_id, expected_revision, patch = {} }) {
    const allowed = ["state", "status_message", "last_message_id", "artifacts", "error", "finished_at"];
    const cols = allowed.filter((key) => patch[key] !== undefined);
    const jsonCols = new Set(["artifacts"]);
    const values = cols.map((key) => (jsonCols.has(key) ? JSON.stringify(patch[key]) : patch[key]));
    const assignments = cols.map((key, i) => `${key}=$${i + 1}`).join(", ");
    let applied = false;
    if (assignments) {
      const n = cols.length;
      const result = await this.db.prepare(
        `UPDATE a2a_tasks SET ${assignments}, revision=revision+1, updated_at=now()
          WHERE task_id=$${n + 1} AND revision=$${n + 2}`,
      ).run(...values, task_id, expected_revision);
      applied = Number(result.changes) === 1;
    }
    const row = this._mapA2ATask(await this.db.prepare("SELECT * FROM a2a_tasks WHERE task_id=$1").get(task_id));
    return { applied, task: row };
  }

  async addA2AMessage({ message_id, task_id, role, parts }) {
    return this._serial(async () => {
      const id = await this.store._nextId("a2a_messages");
      await this.store._insertRow("a2a_messages", ["id", "message_id", "task_id", "role", "parts"],
        [id, message_id, task_id, role, JSON.stringify(parts || [])]);
      return this._mapA2AMessage(await this.db.prepare("SELECT * FROM a2a_messages WHERE message_id=$1").get(message_id));
    });
  }

  async getA2AMessage({ message_id }) {
    return this._mapA2AMessage(await this.db.prepare("SELECT * FROM a2a_messages WHERE message_id=$1").get(message_id));
  }

  _mapA2AInstance(row) {
    if (!row) return null;
    return {
      id: row.id,
      instanceId: row.instance_id,
      name: row.name,
      description: row.description,
      version: row.version,
      workspaceId: row.workspace_id,
      skills: _j(row.skills) || [],
      tokenEnv: row.token_env,
      approvalPolicy: row.approval_policy,
      enabled: Number(row.enabled) === 1,
      createdAt: _utcTimestamp(row.created_at),
      updatedAt: _utcTimestamp(row.updated_at),
    };
  }

  _mapA2AContext(row) {
    if (!row) return null;
    return {
      id: row.id,
      contextId: row.context_id,
      instanceId: row.instance_id,
      sessionId: row.session_id,
      createdAt: _utcTimestamp(row.created_at),
      updatedAt: _utcTimestamp(row.updated_at),
    };
  }

  _mapA2ATask(row) {
    if (!row) return null;
    return {
      id: row.id,
      taskId: row.task_id,
      contextId: row.context_id,
      sessionId: row.session_id,
      instanceId: row.instance_id,
      skill: row.skill,
      state: row.state,
      statusMessage: row.status_message,
      lastMessageId: row.last_message_id,
      input: _j(row.input) || {},
      artifacts: _j(row.artifacts) || [],
      error: row.error,
      revision: row.revision,
      createdAt: _utcTimestamp(row.created_at),
      updatedAt: _utcTimestamp(row.updated_at),
      finishedAt: _utcTimestamp(row.finished_at),
    };
  }

  _mapA2AMessage(row) {
    if (!row) return null;
    return {
      id: row.id,
      messageId: row.message_id,
      taskId: row.task_id,
      role: row.role,
      parts: _j(row.parts) || [],
      createdAt: _utcTimestamp(row.created_at),
    };
  }
}

const __exports = { A2ARepository };
export { A2ARepository };
export default __exports;
