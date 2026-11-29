"use strict";

import { utcTimestamp as _utcTimestamp, parseJson as _j } from "../codec.js";

// Host-level scheduled tasks. One row is a complete snapshot; `revision` is the
// CAS version used by schedule_edit and delivery commits.
class ScheduleRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  _serial(task) {
    return this.store._serial(task);
  }

  async createSchedule({ title, prompt, timing, target, next_at }) {
    return this._serial(async () => {
      const max = await this.db.prepare("SELECT COALESCE(MAX(seq),0) AS n FROM schedules").get();
      const seq = Number(max.n) + 1;
      const id = await this.store._nextId("schedules");
      await this.store._insertRow(
        "schedules",
        ["id", "seq", "schedule_id", "title", "prompt", "timing", "target", "status", "next_at"],
        [id, seq, `schedule-${seq}`, title, prompt, JSON.stringify(timing), JSON.stringify(target), "active", next_at],
      );
      return this._mapSchedule(await this.db.prepare("SELECT * FROM schedules WHERE schedule_id=$1").get(`schedule-${seq}`));
    });
  }

  async getSchedule({ schedule_id }) {
    return this._mapSchedule(await this.db.prepare("SELECT * FROM schedules WHERE schedule_id=$1").get(schedule_id));
  }

  async listSchedules() {
    const rows = await this.db.prepare("SELECT * FROM schedules ORDER BY next_at, seq").all();
    return rows.map((row) => this._mapSchedule(row));
  }

  // Compare-and-set by revision. Returns the current row even on failure so the
  // caller can report the actual revision.
  async casSchedule({ schedule_id, expected_revision, patch = {} }) {
    const allowed = ["title", "prompt", "timing", "target", "status", "next_at", "last_delivery"];
    const cols = allowed.filter((key) => patch[key] !== undefined);
    const jsonCols = new Set(["timing", "target", "last_delivery"]);
    const values = cols.map((key) => (jsonCols.has(key) ? JSON.stringify(patch[key]) : patch[key]));
    const assignments = cols.map((key, i) => `${key}=$${i + 1}`).join(", ");
    let applied = false;
    if (assignments) {
      const n = cols.length;
      const result = await this.db.prepare(
        `UPDATE schedules SET ${assignments}, revision=revision+1, updated_at=now()
          WHERE schedule_id=$${n + 1} AND revision=$${n + 2}`,
      ).run(...values, schedule_id, expected_revision);
      applied = Number(result.changes) === 1;
    }
    const row = this._mapSchedule(await this.db.prepare("SELECT * FROM schedules WHERE schedule_id=$1").get(schedule_id));
    return { applied, task: row };
  }

  async deleteSchedule({ schedule_id }) {
    await this.db.prepare("DELETE FROM schedules WHERE schedule_id=$1").run(schedule_id);
    return { schedule_id };
  }

  _mapSchedule(row) {
    if (!row) return null;
    return {
      id: row.id,
      seq: row.seq,
      scheduleId: row.schedule_id,
      title: row.title,
      prompt: row.prompt,
      timing: _j(row.timing) || {},
      target: _j(row.target) || {},
      status: row.status,
      nextAt: _utcTimestamp(row.next_at),
      lastDelivery: _j(row.last_delivery) || null,
      revision: row.revision,
      createdAt: _utcTimestamp(row.created_at),
      updatedAt: _utcTimestamp(row.updated_at),
    };
  }
}

const __exports = { ScheduleRepository };
export { ScheduleRepository };
export default __exports;
