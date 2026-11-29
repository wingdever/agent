"use strict";

import { parseJson as _j } from "../codec.js";

// Agent Team task board repository. One board per root session; task ids are
// `task-<seq>` and deleted rows stay as tombstones.
class TeamRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  _serial(task) {
    return this.store._serial(task);
  }

  async createTeamTask({ team_id, subject, description, blocked_by = [], write_scopes = [] }) {
    return this._serial(async () => {
      const max = await this.db.prepare("SELECT COALESCE(MAX(seq),0) AS n FROM team_tasks WHERE team_id=$1").get(team_id);
      const seq = Number(max.n) + 1;
      const id = await this.store._nextId("team_tasks");
      await this.store._insertRow(
        "team_tasks",
        ["id", "team_id", "seq", "task_id", "revision", "subject", "description", "status", "blocked_by", "write_scopes"],
        [id, team_id, seq, `task-${seq}`, 1, subject, description, "pending", JSON.stringify(blocked_by), JSON.stringify(write_scopes)],
      );
      return this._mapTeamTask(await this.db.prepare("SELECT * FROM team_tasks WHERE team_id=$1 AND task_id=$2").get(team_id, `task-${seq}`));
    });
  }

  async getTeamTask({ team_id, task_id }) {
    return this._mapTeamTask(
      await this.db.prepare("SELECT * FROM team_tasks WHERE team_id=$1 AND task_id=$2").get(team_id, task_id),
    );
  }

  async listTeamTasks({ team_id }) {
    const rows = await this.db.prepare("SELECT * FROM team_tasks WHERE team_id=$1 ORDER BY seq").all(team_id);
    return rows.map((r) => this._mapTeamTask(r));
  }

  async countActiveTeamTasks({ team_id }) {
    const row = await this.db.prepare("SELECT COUNT(*) AS n FROM team_tasks WHERE team_id=$1 AND status!='deleted'").get(team_id);
    return Number(row.n);
  }

  // Compare-and-set by revision. Returns the row even on failure so the caller
  // can report the actual current revision.
  async casTeamTask({ team_id, task_id, expected_revision, patch = {} }) {
    const allowed = ["subject", "description", "status", "owner_id", "owner_name", "blocked_by", "write_scopes"];
    const cols = allowed.filter((key) => patch[key] !== undefined);
    const jsonCols = new Set(["blocked_by", "write_scopes"]);
    const values = cols.map((key) => (jsonCols.has(key) ? JSON.stringify(patch[key]) : patch[key]));
    const assignments = cols.map((key, i) => `${key}=$${i + 1}`).join(", ");
    let applied = false;
    if (assignments) {
      const n = cols.length;
      const result = await this.db.prepare(
        `UPDATE team_tasks SET ${assignments}, revision=revision+1, updated_at=now()
          WHERE team_id=$${n + 1} AND task_id=$${n + 2} AND revision=$${n + 3}`,
      ).run(...values, team_id, task_id, expected_revision);
      applied = Number(result.changes) === 1;
    }
    const row = this._mapTeamTask(
      await this.db.prepare("SELECT * FROM team_tasks WHERE team_id=$1 AND task_id=$2").get(team_id, task_id),
    );
    return { applied, task: row };
  }

  _mapTeamTask(row) {
    if (!row) return null;
    return {
      id: row.id,
      teamId: row.team_id,
      seq: row.seq,
      taskId: row.task_id,
      revision: row.revision,
      subject: row.subject,
      description: row.description,
      status: row.status,
      ownerId: row.owner_id,
      ownerName: row.owner_name,
      blockedBy: _j(row.blocked_by) || [],
      writeScopes: _j(row.write_scopes) || [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

const __exports = { TeamRepository };
export { TeamRepository };
export default __exports;
