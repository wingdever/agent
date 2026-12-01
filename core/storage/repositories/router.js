"use strict";

// Router repository. The interaction area itself is not a row: holder and
// governance binding live in user/router.json. This repository owns the three
// work tables: Tasks, Assignments and Reports.
//
// Settlement is idempotent by assignment: the first caller inserts one Report
// and ends the Assignment/Task; later callers re-apply the status updates and
// return the existing row. That makes a bridge retry or a replayed SSE frame
// safe after a partial write.

export class RouterRepository {
  constructor(store) {
    this.store = store;
  }

  async createTask({ title, prompt, cwd = null, workerId, now }) {
    return this.store._serial(async () => {
      const taskId = await this.store._nextId("router_tasks");
      const assignmentId = await this.store._nextId("router_assignments");
      const cwdPath = cwd && typeof cwd.path === "string" ? cwd.path : null;
      const cwdMachine = cwd && cwd.machine ? cwd.machine : null;
      await this.store.db.prepare(
        `INSERT INTO router_tasks (id, title, prompt, cwd_path, cwd_machine, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'open', $6, $7)`,
      ).run(taskId, title || "router task", prompt, cwdPath, cwdMachine, now, now);
      await this.store.db.prepare(
        `INSERT INTO router_assignments (id, task_id, status, worker_id, created_at)
         VALUES ($1, $2, 'pending', $3, $4)`,
      ).run(assignmentId, taskId, workerId, now);
      return { taskId, assignmentId };
    });
  }

  async getTask(taskId) {
    const row = await this.store.db.prepare(
      `SELECT t.id AS task_id, t.title, t.prompt, t.cwd_path, t.cwd_machine, t.status AS task_status,
              (SELECT worker_id FROM router_assignments WHERE task_id=t.id ORDER BY id DESC LIMIT 1) AS worker_id,
              (SELECT acp_session_id FROM router_assignments WHERE task_id=t.id ORDER BY id DESC LIMIT 1) AS acp_session_id
       FROM router_tasks t WHERE t.id=$1`,
    ).get(Number(taskId));
    if (!row) return null;
    return {
      taskId: row.task_id,
      title: row.title,
      prompt: row.prompt,
      cwd: row.cwd_path ? { path: row.cwd_path, machine: row.cwd_machine } : null,
      status: row.task_status,
      workerId: row.worker_id,
      acpSessionId: row.acp_session_id || null,
    };
  }

  async listAssignments(taskId) {
    const rows = await this.store.db.prepare(
      `SELECT a.id AS assignment_id, a.task_id, a.worker_id, a.status AS assignment_status,
              a.stop_reason, a.acp_session_id, a.created_at, a.ended_at,
              r.id AS report_id, r.status AS report_status, r.summary,
              r.reviewed_at, r.reviewed_by
       FROM router_assignments a
       LEFT JOIN router_reports r ON r.assignment_id=a.id
       WHERE a.task_id=$1 ORDER BY a.id ASC`,
    ).all(Number(taskId));
    return rows.map((row) => ({
      assignmentId: row.assignment_id,
      taskId: row.task_id,
      workerId: row.worker_id,
      assignmentStatus: row.assignment_status,
      stopReason: row.stop_reason,
      acpSessionId: row.acp_session_id || null,
      createdAt: row.created_at,
      endedAt: row.ended_at,
      reportId: row.report_id,
      reportStatus: row.report_status,
      summary: row.summary,
      reviewedAt: row.reviewed_at,
      reviewedBy: row.reviewed_by,
    }));
  }

  async createAssignment({ taskId, workerId, now }) {
    return this.store._serial(async () => {
      const task = await this.store.db.prepare("SELECT id, status FROM router_tasks WHERE id=$1").get(Number(taskId));
      if (!task) throw new Error(`router task not found: ${taskId}`);
      if (task.status === "ended") throw new Error(`router task is closed: ${taskId}`);
      const assignmentId = await this.store._nextId("router_assignments");
      await this.store.db.prepare(
        `INSERT INTO router_assignments (id, task_id, status, worker_id, created_at)
         VALUES ($1, $2, 'pending', $3, $4)`,
      ).run(assignmentId, task.id, workerId, now);
      await this.store.db.prepare(
        "UPDATE router_tasks SET status='open', updated_at=$2 WHERE id=$1",
      ).run(task.id, now);
      return { taskId: task.id, assignmentId };
    });
  }

  async closeTask({ taskId, now }) {
    const id = Number(taskId);
    const task = await this.store.db.prepare("SELECT id FROM router_tasks WHERE id=$1").get(id);
    if (!task) throw new Error(`router task not found: ${taskId}`);
    await this.store.db.prepare(
      "UPDATE router_tasks SET status='ended', updated_at=$2 WHERE id=$1",
    ).run(id, now);
    return { taskId: id, status: "ended" };
  }

  async settleReport({ assignmentId, status, summary = "", acpSessionId = null, now }) {
    return this.store._serial(async () => {
      const assignment = await this.store.db.prepare(
        "SELECT id, task_id FROM router_assignments WHERE id=$1",
      ).get(assignmentId);
      if (!assignment) return { created: false, assignment: null, report: null };

      const existing = await this.store.db.prepare(
        "SELECT id, assignment_id, status, summary, reviewed_at, reviewed_by, created_at FROM router_reports WHERE assignment_id=$1",
      ).get(assignmentId);

      let report = existing;
      let created = false;
      if (!existing) {
        await this.store.db.prepare(
          "INSERT INTO router_reports (assignment_id, status, summary, created_at) VALUES ($1, $2, $3, $4)",
        ).run(assignmentId, status, summary, now);
        report = await this.store.db.prepare(
          "SELECT id, assignment_id, status, summary, reviewed_at, reviewed_by, created_at FROM router_reports WHERE assignment_id=$1",
        ).get(assignmentId);
        created = true;
      }

      await this.store.db.prepare(
        `UPDATE router_assignments
         SET status='ended', stop_reason=$2, ended_at=$3, acp_session_id=COALESCE($4, acp_session_id)
         WHERE id=$1`,
      ).run(assignmentId, status, now, acpSessionId || null);
      // A Report ends the Assignment, not the Task: the Task remains a live
      // thread so router_continue can append another Assignment to it.
      await this.store.db.prepare(
        `UPDATE router_tasks
         SET status=CASE WHEN status='ended' THEN status ELSE 'open' END, updated_at=$2
         WHERE id=$1`,
      ).run(assignment.task_id, now);

      return { created, assignment, report };
    });
  }

  async listTasks() {
    const rows = await this.store.db.prepare(
      `SELECT t.id AS task_id, t.title, t.prompt, t.cwd_path, t.cwd_machine, t.status AS task_status,
              a.id AS assignment_id, a.status AS assignment_status, a.worker_id, a.stop_reason,
              a.acp_session_id,
              r.id AS report_id, r.status AS report_status, r.summary, r.reviewed_at, r.reviewed_by
       FROM router_tasks t
       LEFT JOIN router_assignments a ON a.id = (
         SELECT id FROM router_assignments WHERE task_id=t.id ORDER BY id DESC LIMIT 1
       )
       LEFT JOIN router_reports r ON r.assignment_id = a.id
       ORDER BY t.id DESC, a.id DESC`,
    ).all();
    return rows.map((row) => ({
      taskId: row.task_id,
      title: row.title,
      prompt: row.prompt,
      cwd: row.cwd_path ? { path: row.cwd_path, machine: row.cwd_machine } : null,
      taskStatus: row.task_status,
      assignmentId: row.assignment_id,
      assignmentStatus: row.assignment_status,
      workerId: row.worker_id,
      stopReason: row.stop_reason,
      acpSessionId: row.acp_session_id || null,
      reportId: row.report_id,
      reportStatus: row.report_status,
      summary: row.summary,
      reviewedAt: row.reviewed_at,
      reviewedBy: row.reviewed_by,
    }));
  }

  async reviewReport({ reportId, reviewedBy, now }) {
    const id = Number(reportId);
    const row = await this.store.db.prepare("SELECT id FROM router_reports WHERE id=$1").get(id);
    if (!row) throw new Error("report not found: " + reportId);
    const who = String(reviewedBy || "human");
    await this.store.db.prepare(
      "UPDATE router_reports SET reviewed_at=$2, reviewed_by=$3 WHERE id=$1",
    ).run(id, now, who);
    return { reportId: id, reviewedAt: now, reviewedBy: who };
  }
}

export default { RouterRepository };
