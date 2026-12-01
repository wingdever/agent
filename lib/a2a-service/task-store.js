"use strict";

// A2A Task storage. The A2A service is the only writer: core reads task state
// over HTTP and never opens this file for writes. SQLite WAL is enough because
// claims are CAS updates in one process, not cross-process coordination.
//
// Tables:
//   a2a_tasks    task row, including state, lease and revision
//   a2a_messages message history, message_id is the idempotency key
//   a2a_events   append-only SSE outbox; seq is monotonic
//
// docs/runtime/a2a-service.md §6, §7.

import crypto from "node:crypto";
import { createSqliteAdapter } from "../channel-history/sqlite-adapter.js";

export const TERMINAL_STATES = new Set(["COMPLETED", "FAILED", "CANCELED", "REJECTED"]);
export const ACTIVE_STATES = new Set(["SUBMITTED", "WORKING"]);

const DDL = `
CREATE TABLE IF NOT EXISTS a2a_tasks (
  task_id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  context_id TEXT NOT NULL,
  skill TEXT,
  state TEXT NOT NULL,
  input TEXT NOT NULL,
  artifacts TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  last_message_id TEXT,
  lease_owner TEXT,
  lease_token TEXT,
  lease_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_context ON a2a_tasks(context_id, state);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_state ON a2a_tasks(state);
CREATE INDEX IF NOT EXISTS idx_a2a_tasks_message ON a2a_tasks(last_message_id);

CREATE TABLE IF NOT EXISTS a2a_messages (
  message_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  role TEXT NOT NULL,
  parts TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_a2a_messages_task ON a2a_messages(task_id, created_at);

CREATE TABLE IF NOT EXISTS a2a_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  task_id TEXT,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_a2a_events_task ON a2a_events(task_id, seq);
`;

function now() {
  return new Date().toISOString();
}

function plusMs(ms) {
  return new Date(Date.now() + Math.max(0, Number(ms) || 0)).toISOString();
}

function parseJson(value, fallback) {
  if (value == null || value === "") return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed == null ? fallback : parsed;
  } catch (_) {
    return fallback;
  }
}

function json(value) {
  return JSON.stringify(value == null ? null : value);
}

function taskFromRow(row) {
  if (!row) return null;
  return {
    taskId: row.task_id,
    instanceId: row.instance_id,
    contextId: row.context_id,
    skill: row.skill || "",
    state: row.state,
    input: parseJson(row.input, {}),
    artifacts: parseJson(row.artifacts, []),
    error: parseJson(row.error, null),
    revision: Number(row.revision),
    lastMessageId: row.last_message_id || null,
    leaseOwner: row.lease_owner || null,
    leaseToken: row.lease_token || null,
    leaseExpiresAt: row.lease_expires_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at || null,
  };
}

function messageFromRow(row) {
  if (!row) return null;
  return {
    messageId: row.message_id,
    taskId: row.task_id,
    role: row.role,
    parts: parseJson(row.parts, []),
    createdAt: row.created_at,
  };
}

export function isTerminalState(state) {
  return TERMINAL_STATES.has(state);
}

/**
 * @param {{file?: string, log?: Function}} options
 */
export async function createA2ATaskStore({ file = ":memory:", log = () => {} } = {}) {
  const db = await createSqliteAdapter({ file });
  // better-sqlite3 prepares one statement at a time; keep the DDL split so the
  // shared adapter's run() stays the only SQL entry point.
  for (const statement of DDL.split(";").map((part) => part.trim()).filter(Boolean)) {
    db.run(statement);
  }
  const listeners = new Set();
  let closed = false;

  const selectTask = (taskId) => taskFromRow(
    db.all("SELECT * FROM a2a_tasks WHERE task_id = ?", [String(taskId || "")])[0]
  );
  const selectMessage = (messageId) => messageFromRow(
    db.all("SELECT * FROM a2a_messages WHERE message_id = ?", [String(messageId || "")])[0]
  );

  function emitEvent(event) {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        log(`[a2a-store] event listener failed: ${(error && error.message) || error}`);
      }
    }
  }

  function appendEvent(type, task, payload = null) {
    const value = payload == null ? task : payload;
    const result = db.run(
      "INSERT INTO a2a_events(type, task_id, payload, created_at) VALUES (?, ?, ?, ?)",
      [String(type), task && task.taskId ? task.taskId : null, json(value), now()]
    );
    const event = {
      seq: Number(result.lastInsertRowid),
      type: String(type),
      task: value,
      createdAt: now(),
    };
    emitEvent(event);
    return event;
  }

  function listEventsAfter(seq = 0, { limit = 1000 } = {}) {
    const rows = db.all(
      "SELECT * FROM a2a_events WHERE seq > ? ORDER BY seq ASC LIMIT ?",
      [Number(seq) || 0, Math.max(1, Number(limit) || 1000)]
    );
    return rows.map((row) => ({
      seq: Number(row.seq),
      type: row.type,
      task: parseJson(row.payload, null),
      createdAt: row.created_at,
    }));
  }

  function latestSeq() {
    const row = db.all("SELECT MAX(seq) AS seq FROM a2a_events", [])[0];
    return row && row.seq != null ? Number(row.seq) : 0;
  }

  function onEvent(listener) {
    if (typeof listener !== "function") throw new TypeError("onEvent needs a function");
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function createTaskWithMessage({ task, message }) {
    if (!task || !task.taskId) throw new TypeError("createTaskWithMessage needs task.taskId");
    if (!message || !message.messageId) throw new TypeError("createTaskWithMessage needs message.messageId");
    const createdAt = task.createdAt || now();
    try {
      db.transaction(() => {
        db.run(
          `INSERT INTO a2a_tasks(
             task_id, instance_id, context_id, skill, state, input, artifacts, error,
             revision, last_message_id, lease_owner, lease_token, lease_expires_at,
             created_at, updated_at, finished_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            task.taskId,
            task.instanceId,
            task.contextId,
            task.skill || "",
            task.state || "SUBMITTED",
            json(task.input || {}),
            json(task.artifacts || []),
            task.error == null ? null : json(task.error),
            Number(task.revision) || 1,
            message.messageId,
            null, null, null,
            createdAt, createdAt, task.finishedAt || null,
          ]
        );
        db.run(
          "INSERT INTO a2a_messages(message_id, task_id, role, parts, created_at) VALUES (?, ?, ?, ?, ?)",
          [message.messageId, task.taskId, message.role || "user", json(message.parts || []), message.createdAt || createdAt]
        );
      });
    } catch (error) {
      // Duplicate message_id races are idempotency, not a storage failure.
      if (error && String(error.code || "").includes("SQLITE_CONSTRAINT")) {
        const duplicate = new Error("duplicate message id");
        duplicate.code = "DUPLICATE_MESSAGE";
        throw duplicate;
      }
      throw error;
    }
    return selectTask(task.taskId);
  }

  function appendMessageToTask({ taskId, message, onlySubmitted = false }) {
    if (!message || !message.messageId) throw new TypeError("appendMessageToTask needs message.messageId");
    try {
      db.transaction(() => {
        const task = selectTask(taskId);
        if (!task) throw Object.assign(new Error("task not found"), { code: "TASK_NOT_FOUND" });
        if (onlySubmitted && task.state !== "SUBMITTED") {
          throw Object.assign(new Error("task is no longer resumable"), { code: "TASK_NOT_RESUMABLE" });
        }
        const input = task.input && typeof task.input === "object" ? task.input : {};
        const messages = Array.isArray(input.messages) ? input.messages.slice() : [];
        if (input.message && !messages.length) messages.push(input.message);
        messages.push({ messageId: message.messageId, role: message.role || "user", parts: message.parts || [] });
        const nextInput = { ...input, messages };
        db.run(
          "INSERT INTO a2a_messages(message_id, task_id, role, parts, created_at) VALUES (?, ?, ?, ?, ?)",
          [message.messageId, taskId, message.role || "user", json(message.parts || []), message.createdAt || now()]
        );
        const changes = db.run(
          `UPDATE a2a_tasks
              SET input = ?, last_message_id = ?, revision = revision + 1, updated_at = ?
            WHERE task_id = ?${onlySubmitted ? " AND state = 'SUBMITTED'" : ""}`,
          [json(nextInput), message.messageId, now(), taskId]
        ).changes;
        if (onlySubmitted && changes !== 1) {
          throw Object.assign(new Error("task is no longer resumable"), { code: "TASK_NOT_RESUMABLE" });
        }
      });
    } catch (error) {
      if (error && String(error.code || "").includes("SQLITE_CONSTRAINT")) {
        const duplicate = new Error("duplicate message id");
        duplicate.code = "DUPLICATE_MESSAGE";
        throw duplicate;
      }
      throw error;
    }
    return selectTask(taskId);
  }

  function findTaskByMessageId(messageId) {
    const row = db.all(
      "SELECT task_id FROM a2a_messages WHERE message_id = ?",
      [String(messageId || "")]
    )[0];
    return row ? selectTask(row.task_id) : null;
  }

  function findActiveTaskByContext(contextId, { excludeTaskId = null } = {}) {
    const rows = db.all(
      "SELECT * FROM a2a_tasks WHERE context_id = ? AND state IN ('SUBMITTED','WORKING')",
      [String(contextId || "")]
    );
    return rows.map(taskFromRow).find((task) => task.taskId !== excludeTaskId) || null;
  }

  function claimTask({ taskId, owner, ttlMs = 60_000 }) {
    const result = db.transaction(() => {
      const task = selectTask(taskId);
      if (!task) return { applied: false, missing: true, task: null };
      if (task.state !== "SUBMITTED") return { applied: false, task };
      const leaseToken = crypto.randomUUID();
      const at = now();
      const expires = plusMs(ttlMs);
      const changes = db.run(
        `UPDATE a2a_tasks
            SET state = 'WORKING', lease_owner = ?, lease_token = ?, lease_expires_at = ?,
                updated_at = ?, revision = revision + 1
          WHERE task_id = ? AND state = 'SUBMITTED'`,
        [String(owner || ""), leaseToken, expires, at, taskId]
      ).changes;
      if (changes !== 1) return { applied: false, task: selectTask(taskId) };
      return { applied: true, leaseToken, task: selectTask(taskId) };
    });
    if (result.applied) {
      appendEvent("task.working", result.task);
    }
    return result;
  }

  function heartbeatTask({ taskId, leaseToken, ttlMs = 60_000 }) {
    const result = db.transaction(() => {
      const task = selectTask(taskId);
      if (!task) return { applied: false, missing: true, task: null };
      if (task.state !== "WORKING" || task.leaseToken !== leaseToken) {
        return { applied: false, task };
      }
      const changes = db.run(
        `UPDATE a2a_tasks SET lease_expires_at = ?, updated_at = ?
          WHERE task_id = ? AND state = 'WORKING' AND lease_token = ?`,
        [plusMs(ttlMs), now(), taskId, leaseToken]
      ).changes;
      return { applied: changes === 1, task: selectTask(taskId) };
    });
    return result;
  }

  function settleTask({ taskId, leaseToken, state, artifacts = [], error = null }) {
    if (!TERMINAL_STATES.has(state) || state === "CANCELED") {
      throw new TypeError(`settleTask state must be COMPLETED/FAILED/REJECTED, got ${state}`);
    }
    const result = db.transaction(() => {
      const current = selectTask(taskId);
      if (!current) return { applied: false, missing: true, task: null };
      // A canceled task keeps its terminal state. A late result is acknowledged
      // as ignored, never turned back into COMPLETED.
      if (current.state === "CANCELED") return { applied: false, ignored: true, task: current };
      if (current.state !== "WORKING" || current.leaseToken !== leaseToken) {
        return { applied: false, task: current };
      }
      const at = now();
      const changes = db.run(
        `UPDATE a2a_tasks
            SET state = ?, artifacts = ?, error = ?, finished_at = ?, updated_at = ?,
                lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
                revision = revision + 1
          WHERE task_id = ? AND state = 'WORKING' AND lease_token = ?`,
        [state, json(artifacts || []), error == null ? null : json(error), at, at, taskId, leaseToken]
      ).changes;
      if (changes !== 1) return { applied: false, task: selectTask(taskId) };
      return { applied: true, task: selectTask(taskId) };
    });
    if (result.applied) appendEvent("task.result", result.task);
    return result;
  }

  function cancelTask(taskId) {
    const result = db.transaction(() => {
      const current = selectTask(taskId);
      if (!current) return { applied: false, missing: true, task: null };
      if (isTerminalState(current.state)) return { applied: false, task: current };
      const at = now();
      const changes = db.run(
        `UPDATE a2a_tasks
            SET state = 'CANCELED', finished_at = ?, updated_at = ?,
                lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
                revision = revision + 1
          WHERE task_id = ? AND state NOT IN ('COMPLETED','FAILED','CANCELED','REJECTED')`,
        [at, at, taskId]
      ).changes;
      if (changes !== 1) return { applied: false, task: selectTask(taskId) };
      return { applied: true, previousState: current.state, task: selectTask(taskId) };
    });
    if (result.applied) appendEvent("task.canceled", result.task);
    return result;
  }

  function expireLeases(at = now()) {
    const tasks = db.all(
      "SELECT * FROM a2a_tasks WHERE state = 'WORKING' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?",
      [at]
    ).map(taskFromRow);
    const changed = [];
    for (const task of tasks) {
      const failure = { code: "CORE_LEASE_EXPIRED", message: "worker lease expired" };
      const result = db.transaction(() => {
        const current = selectTask(task.taskId);
        if (!current || current.state !== "WORKING" || !current.leaseExpiresAt || current.leaseExpiresAt >= at) {
          return null;
        }
        const changes = db.run(
          `UPDATE a2a_tasks
              SET state = 'FAILED', error = ?, finished_at = ?, updated_at = ?,
                  lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL,
                  revision = revision + 1
            WHERE task_id = ? AND state = 'WORKING' AND lease_token = ?`,
          [json(failure), at, at, task.taskId, current.leaseToken]
        ).changes;
        return changes === 1 ? selectTask(task.taskId) : null;
      });
      if (result) {
        changed.push(result);
        appendEvent("task.result", result);
      }
    }
    return changed;
  }

  function expireSubmitted({ at = now(), ttlMs = 86_400_000 } = {}) {
    const cutoff = new Date(Date.parse(at) - Math.max(0, Number(ttlMs) || 0)).toISOString();
    const tasks = db.all(
      "SELECT * FROM a2a_tasks WHERE state = 'SUBMITTED' AND created_at < ?",
      [cutoff]
    ).map(taskFromRow);
    const changed = [];
    for (const task of tasks) {
      const failure = { code: "SUBMITTED_EXPIRED", message: "task was not claimed in time" };
      const updated = db.transaction(() => {
        const current = selectTask(task.taskId);
        if (!current || current.state !== "SUBMITTED") return null;
        const changes = db.run(
          `UPDATE a2a_tasks
              SET state = 'FAILED', error = ?, finished_at = ?, updated_at = ?, revision = revision + 1
            WHERE task_id = ? AND state = 'SUBMITTED'`,
          [json(failure), at, at, task.taskId]
        ).changes;
        return changes === 1 ? selectTask(task.taskId) : null;
      });
      if (updated) {
        changed.push(updated);
        appendEvent("task.result", updated);
      }
    }
    return changed;
  }

  function waitForSettlement(taskId, timeoutMs = 300_000) {
    const initial = selectTask(taskId);
    if (!initial) return Promise.resolve(null);
    if (isTerminalState(initial.state)) return Promise.resolve(initial);
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = (task) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        off();
        resolve(task);
      };
      const off = onEvent((event) => {
        const task = event && event.task && event.task.taskId === taskId ? event.task : null;
        if (task && isTerminalState(task.state)) finish(task);
      });
      timer = setTimeout(() => {
        try { finish(selectTask(taskId)); } catch (_) { finish(initial); }
      }, Math.max(0, Number(timeoutMs) || 0));
      if (timer && typeof timer.unref === "function") timer.unref();
      // Recheck after subscribing: a settlement between the initial read and
      // the listener registration must not be missed.
      const current = selectTask(taskId);
      if (!current || isTerminalState(current.state)) finish(current || initial);
    });
  }

  function listTasks({ contextId = null, state = null } = {}) {
    const clauses = [];
    const params = [];
    if (contextId) { clauses.push("context_id = ?"); params.push(String(contextId)); }
    if (state) { clauses.push("state = ?"); params.push(String(state)); }
    const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
    return db.all(`SELECT * FROM a2a_tasks${where} ORDER BY created_at DESC`, params).map(taskFromRow);
  }

  function close() {
    if (closed) return;
    closed = true;
    listeners.clear();
    db.close();
  }

  return {
    file,
    db,
    getTask: selectTask,
    getMessage: selectMessage,
    findTaskByMessageId,
    findActiveTaskByContext,
    createTaskWithMessage,
    appendMessageToTask,
    claimTask,
    heartbeatTask,
    settleTask,
    cancelTask,
    expireLeases,
    expireSubmitted,
    listTasks,
    appendEvent,
    listEventsAfter,
    latestSeq,
    onEvent,
    waitForSettlement,
    close,
  };
}

export default { createA2ATaskStore, TERMINAL_STATES, ACTIVE_STATES, isTerminalState };
