"use strict";

// Jobs repository: user-facing jobs delegated to a human (user_jobs) and
// background jobs owned by this runtime (jobs + job_owners). Store.run keeps
// the old op names as a compatibility facade.
class JobsRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  _serial(task) {
    return this.store._serial(task);
  }

  // ---- user jobs: tasks the model delegates to the human ----
  _mapUserJob(row) {
    if (!row) return null;
    return {
      jobId: row.job_id,
      sessionId: row.session_id,
      status: row.status,
      description: row.description,
      title: row.title,
      result: row.result,
    };
  }

  async createUserJob({ job_id, session_id, status = "pending", description, title }) {
    return this._serial(async () => {
      const id = await this.store._nextId("user_jobs");
      await this.store._insertRow(
        "user_jobs",
        ["id", "job_id", "session_id", "status", "description", "title"],
        [id, job_id, session_id, status, description, title || null],
      );
      return this._mapUserJob(await this.db.prepare("SELECT * FROM user_jobs WHERE job_id=$1").get(job_id));
    });
  }

  async getUserJob({ job_id }) {
    const row = await this.db.prepare("SELECT * FROM user_jobs WHERE job_id=$1").get(job_id);
    return this._mapUserJob(row);
  }

  async listUserJobs({ session_id }) {
    const rows = await this.db.prepare("SELECT * FROM user_jobs WHERE session_id=$1 ORDER BY created_at DESC").all(session_id);
    return rows.map((r) => this._mapUserJob(r));
  }

  async completeUserJob({ job_id, result }) {
    await this.db.prepare("UPDATE user_jobs SET status='completed', result=$1, updated_at=now() WHERE job_id=$2").run(result || null, job_id);
    return this._mapUserJob(await this.db.prepare("SELECT * FROM user_jobs WHERE job_id=$1").get(job_id));
  }

  async killUserJob({ job_id }) {
    await this.db.prepare("UPDATE user_jobs SET status='killed', updated_at=now() WHERE job_id=$1").run(job_id);
    return this._mapUserJob(await this.db.prepare("SELECT * FROM user_jobs WHERE job_id=$1").get(job_id));
  }

  // ---- background jobs（agent 自己的后台工作，不是派给真人的 user_jobs）----
  async createJob({ job_id, session_id, kind, label, status = "running", output = null, owner_pid = null, boot = null }) {
    return this._serial(async () => {
      const id = await this.store._nextId("jobs");
      await this.store._insertRow(
        "jobs",
        ["id", "job_id", "session_id", "kind", "label", "status", "output"],
        [id, job_id, session_id, kind, label || null, status, output],
      );
      if (owner_pid != null || boot != null) {
        await this.store._insertRow(
          "job_owners",
          ["id", "job_id", "pid", "boot"],
          [await this.store._nextId("job_owners"), job_id, owner_pid, boot],
        );
      }
      return this._mapJob(await this.db.prepare("SELECT * FROM jobs WHERE job_id=$1").get(job_id));
    });
  }

  async getJob({ job_id }) {
    return this._mapJob(await this.db.prepare("SELECT * FROM jobs WHERE job_id=$1").get(job_id));
  }

  async listJobs({ session_id }) {
    const rows = await this.db.prepare("SELECT * FROM jobs WHERE session_id=$1 ORDER BY created_at DESC").all(session_id);
    return rows.map((r) => this._mapJob(r));
  }

  async completeJob({ job_id, status, detail = null, result = null, output = null }) {
    await this.db.prepare(
      "UPDATE jobs SET status=$1, detail=$2, result=$3, output=$4, finished_at=now(), updated_at=now() WHERE job_id=$5",
    ).run(status, detail, result, output, job_id);
    return this._mapJob(await this.db.prepare("SELECT * FROM jobs WHERE job_id=$1").get(job_id));
  }

  async killJob({ job_id }) {
    await this.db.prepare(
      "UPDATE jobs SET status='killed', finished_at=now(), updated_at=now() WHERE job_id=$1 AND status='running'",
    ).run(job_id);
    return this._mapJob(await this.db.prepare("SELECT * FROM jobs WHERE job_id=$1").get(job_id));
  }

  // 进程重启后的孤儿判定需要看 owner_pid 是否还活着，这里只提供行，
  // 由 JobService 决定“回收还是跳过”（同一库可能被桌面端与通道进程共用）。
  async listRunningJobs() {
    const rows = await this.db.prepare(
      `SELECT jobs.id, jobs.job_id, jobs.session_id, jobs.kind, jobs.label, jobs.status,
              jobs.detail, jobs.result, jobs.output, jobs.created_at, jobs.started_at,
              jobs.finished_at, job_owners.pid AS owner_pid, job_owners.boot AS boot
         FROM jobs LEFT JOIN job_owners ON job_owners.job_id = jobs.job_id
        WHERE jobs.status='running'`,
    ).all();
    return rows.map((r) => this._mapJob(r));
  }

  async failJob({ job_id, detail = "interrupted by restart" }) {
    await this.db.prepare(
      "UPDATE jobs SET status='failed', detail=$1, finished_at=now(), updated_at=now() WHERE job_id=$2 AND status='running'",
    ).run(detail, job_id);
    return this._mapJob(await this.db.prepare("SELECT * FROM jobs WHERE job_id=$1").get(job_id));
  }

  _mapJob(row) {
    if (!row) return null;
    return {
      id: row.id,
      jobId: row.job_id,
      sessionId: row.session_id,
      kind: row.kind,
      label: row.label,
      status: row.status,
      detail: row.detail,
      result: row.result,
      output: row.output,
      ownerPid: row.owner_pid,
      boot: row.boot,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }
}

const __exports = { JobsRepository };
export { JobsRepository };
export default __exports;
