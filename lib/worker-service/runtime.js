"use strict";

// Standalone worker bridge. One process owns one external worker (CodeBuddy
// over ACP), its report history and an HTTP/SSE surface the router subscribes
// to. It does NOT import core: the router never spawns a worker process itself.
//
// Reuses the channel-service trust parts (instance lock, bearer token, SQLite
// WAL adapter) but not the channel driver contract: workers receive assignments
// and return their final output, not inbound chat messages.

import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";

import { acquireChannelLock, releaseChannelLock } from "../channel-lock.js";
import { ensureServiceToken, authHeaders } from "../channel-token.js";
import { createSqliteAdapter } from "../channel-history/sqlite-adapter.js";
import { PROJECT_ROOT } from "../paths/index.js";
import { finalReport } from "../worker-driver/final-report.js";
import { openAcpSession } from "./acp-session.js";

const MAX_BODY_BYTES = 256 * 1024;
const DEFAULT_PORT_FILE = "data";
const DEFAULT_SESSION_IDLE_MS = 30 * 60 * 1000;
const DEFAULT_MAX_SESSIONS = 8;

function readBody(req, onTooLarge) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
        onTooLarge();
        resolve(null);
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", () => resolve(null));
  });
}

function writeFrame(res, frame) {
  if (res.destroyed || res.writableEnded) return false;
  try {
    res.write(`data: ${JSON.stringify(frame)}\n\n`);
    return true;
  } catch (_) {
    return false;
  }
}

function defaultHistoryFile(instanceId) {
  return path.join(PROJECT_ROOT, DEFAULT_PORT_FILE, "workers", `reports-${instanceId}.db`);
}

// Tell systemd the HTTP surface is live. Outside systemd there is no
// NOTIFY_SOCKET, so this is a no-op and the bridge still runs standalone.
function notifyReady() {
  if (!process.env.NOTIFY_SOCKET) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn("systemd-notify", ["--ready"], { stdio: "ignore" });
    child.once("error", () => resolve(false));
    child.once("close", (code) => resolve(code === 0));
  });
}

/**
 * Start one worker bridge for one worker type. Workspace instances are
 * resolved per assignment through deps.resolveInstance.
 *
 * @param {Object} options
 * @param {string} options.instanceId  unique id for lock/token/history
 * @param {Object} options.worker      { id, type, command, args, env }
 * @param {number} [options.port]      0 = ephemeral
 * @param {string} [options.host]
 * @param {string} [options.token]     shared bearer token; auto-created if omitted
 * @param {string} [options.historyFile]
 * @param {number} [options.sessionIdleMs]  close idle ACP sessions after this
 * @param {number} [options.maxSessions]    cap live ACP sessions per bridge
 * @param {Function} [options.log]
 * @param {Object} [options.deps]      injectable for tests
 */
function resolvePayloadCwd(value) {
  const raw = typeof value === "string"
    ? value
    : (value && typeof value === "object" && typeof value.path === "string" ? value.path : "");
  return raw.trim() ? path.resolve(raw) : process.cwd();
}

export async function startWorkerBridge({
  instanceId,
  worker,
  port = 0,
  host = "127.0.0.1",
  token = null,
  historyFile = null,
  sessionIdleMs = DEFAULT_SESSION_IDLE_MS,
  maxSessions = DEFAULT_MAX_SESSIONS,
  log = () => {},
  deps = {},
} = {}) {
  const id = String(instanceId || "");
  if (!id) throw new TypeError("startWorkerBridge needs an instanceId");
  if (!worker || typeof worker.command !== "string") {
    throw new TypeError("startWorkerBridge needs a worker with a command");
  }
  if (host !== "127.0.0.1" && host !== "0.0.0.0") {
    throw new TypeError(`bridge host must be 127.0.0.1 or 0.0.0.0, got "${host}"`);
  }

  const dataDir = path.join(PROJECT_ROOT, DEFAULT_PORT_FILE, "workers");
  const acquireLock = deps.acquireLock || acquireChannelLock;
  const releaseLock = deps.releaseLock || releaseChannelLock;
  const ensureToken = deps.ensureToken || ensureServiceToken;
  const createSqlite = deps.createSqlite || createSqliteAdapter;
  const startSession = deps.openWorkerSession || openAcpSession;
  if (typeof startSession !== "function") {
    throw new TypeError("startWorkerBridge requires deps.openWorkerSession");
  }

  const lock = acquireLock(id, { dir: dataDir });
  if (!lock.ok) {
    throw new Error(`worker bridge "${id}" is already running (pid ${lock.pid}); stop it or remove ${lock.file}`);
  }
  const dropLock = () => releaseLock(lock.file);
  const serviceToken = token || ensureToken({ dir: dataDir });

  let db = null;
  let httpServer = null;
  let stopped = false;
  const subscribers = new Set();
  const active = new Map(); // assignmentId -> { controller, promise }
  const chatSessions = new Map(); // sessionId -> handle from openChatSession
  const sessions = new Map(); // sessionKey -> persistent ACP session
  const creatingSessions = new Map(); // sessionKey -> Promise<session>
  const settled = new Set();
  const openChat = deps.openChatSession;
  const resolveInstance = deps.resolveInstance || (() => null);
  const sendReady = deps.notifyReady || notifyReady;
  let sweepTimer = null;

  const closeSession = async (entry) => {
    if (!entry || entry.closed) return;
    entry.closed = true;
    sessions.delete(entry.key);
    try { await entry.handle.close(); } catch (_) {}
  };

  const closeAllSessions = async () => {
    // A session may still be in initialize/newSession when shutdown starts.
    // Wait for those factories so their handles are in `sessions` before close.
    await Promise.allSettled([...creatingSessions.values()]);
    const all = [...sessions.values()];
    await Promise.all(all.map((entry) => closeSession(entry)));
    creatingSessions.clear();
  };

  const closeSessionByKey = async (sessionKey) => {
    const key = String(sessionKey || "");
    if (!key) return false;
    const entry = sessions.get(key);
    if (!entry) return false;
    await closeSession(entry);
    return true;
  };

  const evictIdleSessions = async () => {
    const now = Date.now();
    for (const entry of [...sessions.values()]) {
      if (entry.busy === 0 && sessionIdleMs > 0 && now - entry.lastUsedAt >= sessionIdleMs) {
        await closeSession(entry);
      }
    }
    if (maxSessions > 0 && sessions.size >= maxSessions) {
      const idle = [...sessions.values()]
        .filter((entry) => entry.busy === 0)
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      for (const entry of idle) {
        if (sessions.size < maxSessions) break;
        await closeSession(entry);
      }
    }
  };

  const acquireSession = async (sessionKey, cwd, resumeSessionId = null, sessionWorker = worker) => {
    const key = String(sessionKey);
    const existing = sessions.get(key);
    if (existing) {
      if (existing.cwd !== cwd) {
        throw new Error(`session "${key}" is bound to cwd "${existing.cwd}", not "${cwd}"`);
      }
      existing.lastUsedAt = Date.now();
      existing.reused = true;
      return existing;
    }
    if (creatingSessions.has(key)) return creatingSessions.get(key);

    const creating = (async () => {
      await evictIdleSessions();
      const handle = await startSession({
        worker: sessionWorker,
        cwd,
        resumeSessionId: resumeSessionId || null,
        logger: { info: () => {}, warn: (...parts) => log(...parts) },
      });
      const entry = {
        key,
        cwd,
        handle,
        tail: Promise.resolve(),
        busy: 0,
        lastUsedAt: Date.now(),
        closed: false,
        reused: false,
      };
      sessions.set(key, entry);
      return entry;
    })();
    creatingSessions.set(key, creating);
    try {
      return await creating;
    } finally {
      creatingSessions.delete(key);
    }
  };

  const runOnSession = (entry, job) => {
    const run = entry.tail.catch(() => {}).then(async () => {
      if (entry.closed) throw new Error(`session "${entry.key}" is closed`);
      entry.busy += 1;
      entry.lastUsedAt = Date.now();
      try {
        return await job();
      } finally {
        entry.busy -= 1;
        entry.lastUsedAt = Date.now();
      }
    });
    entry.tail = run.then(() => undefined, () => undefined);
    return run;
  };

  const cleanup = async () => {
    if (stopped) return;
    stopped = true;
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    for (const handle of chatSessions.values()) {
      try { await handle.close(); } catch (_) {}
    }
    chatSessions.clear();
    await closeAllSessions();
    for (const entry of active.values()) entry.controller.abort();
    await Promise.all([...active.values()].map((entry) => entry.promise && entry.promise.catch(() => {})));
    active.clear();
    for (const sub of subscribers) {
      try { sub.res.end(); } catch (_) {}
    }
    subscribers.clear();
    if (httpServer) await new Promise((resolve) => httpServer.close(resolve));
    if (db && typeof db.close === "function") db.close();
    dropLock();
  };

  try {
    const historyPath = historyFile || defaultHistoryFile(id);
    fs.mkdirSync(path.dirname(historyPath), { recursive: true });
    db = await createSqlite({ file: historyPath });
    db.run(
      `CREATE TABLE IF NOT EXISTS worker_reports (
        seq integer PRIMARY KEY AUTOINCREMENT,
        assignment_id text NOT NULL,
        status text NOT NULL,
        summary text NOT NULL,
        acp_session_id text,
        session_key text,
        resumed integer NOT NULL DEFAULT 0,
        session_replaced integer NOT NULL DEFAULT 0,
        created_at text NOT NULL
      )`,
    );
    try {
      const info = await db.all("PRAGMA table_info(worker_reports)") || [];
      const names = new Set(info.map((row) => row && row.name));
      if (!names.has("acp_session_id")) await db.run("ALTER TABLE worker_reports ADD COLUMN acp_session_id text");
      if (!names.has("session_key")) await db.run("ALTER TABLE worker_reports ADD COLUMN session_key text");
      if (!names.has("resumed")) await db.run("ALTER TABLE worker_reports ADD COLUMN resumed integer NOT NULL DEFAULT 0");
      if (!names.has("session_replaced")) await db.run("ALTER TABLE worker_reports ADD COLUMN session_replaced integer NOT NULL DEFAULT 0");
    } catch (err) {
      log(`[${id}] report schema check failed: ${(err && err.message) || err}`);
    }

    if (sessionIdleMs > 0) {
      sweepTimer = setInterval(() => {
        evictIdleSessions().catch((err) => log(`[${id}] session sweep failed: ${(err && err.message) || err}`));
      }, Math.min(sessionIdleMs, 60 * 1000));
      if (typeof sweepTimer.unref === "function") sweepTimer.unref();
    }

    const publish = (frame) => {
      let sent = 0;
      for (const sub of subscribers) if (writeFrame(sub.res, frame)) sent += 1;
      return sent;
    };

    const recordReport = (assignmentId, report, meta = {}) => {
      const key = String(assignmentId || "");
      if (!key || settled.has(key)) return { ok: false, duplicate: true };
      settled.add(key);
      const createdAt = new Date().toISOString();
      const acpSessionId = meta.acpSessionId || null;
      const sessionKey = meta.sessionKey || null;
      const resumed = meta.resumed === true;
      const sessionReplaced = meta.sessionReplaced === true;
      const info = db.run(
        `INSERT INTO worker_reports
         (assignment_id, status, summary, acp_session_id, session_key, resumed, session_replaced, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          key,
          String(report.status || "failed"),
          String(report.summary || ""),
          acpSessionId,
          sessionKey,
          resumed ? 1 : 0,
          sessionReplaced ? 1 : 0,
          createdAt,
        ],
      );
      const seq = Number(info.lastInsertRowid || 0);
      publish({
        type: "report",
        assignmentId: key,
        seq,
        report: { ...report, acpSessionId, sessionKey, resumed, sessionReplaced, createdAt },
      });
      return { ok: true, seq };
    };

    const launch = async (payload) => {
      const assignmentId = String(payload.assignmentId || "");
      if (!assignmentId) return { ok: false, error: "assignmentId is required" };
      if (active.has(assignmentId)) return { ok: false, error: "assignment already running", duplicate: true };
      const controller = new AbortController();
      let instanceWorker = worker;
      if (payload.workspace_id != null || payload.instance != null) {
        instanceWorker = resolveInstance({ workspace_id: payload.workspace_id, instance: payload.instance });
        if (!instanceWorker) return { ok: false, error: "unknown worker instance" };
      }
      const cwd = resolvePayloadCwd(payload.cwd || instanceWorker.workspace);
      const sessionKey = String(payload.sessionKey || `assignment:${assignmentId}`);
      const ephemeral = !payload.sessionKey;
      const resumeSessionId = payload.resumeSessionId ? String(payload.resumeSessionId) : null;
      let entry = null;
      const sessionMeta = () => {
        if (!entry) return { resumed: false, sessionReplaced: Boolean(resumeSessionId) };
        const resumed = entry.reused || entry.handle.resumed === true;
        return {
          resumed,
          sessionReplaced: Boolean(resumeSessionId) && !resumed,
        };
      };
      const promise = Promise.resolve()
        .then(async () => {
          entry = await acquireSession(sessionKey, cwd, resumeSessionId, instanceWorker);
          return runOnSession(entry, async () => {
            if (controller.signal.aborted) throw new Error("assignment cancelled");
            return entry.handle.prompt(String(payload.prompt || ""), { signal: controller.signal });
          });
        })
        .then((result) => {
          if (!settled.has(assignmentId)) {
            recordReport(assignmentId, finalReport(result, null), {
              acpSessionId: result.acpSessionId || (entry && entry.handle.sessionId),
              sessionKey,
              ...sessionMeta(),
            });
          }
        })
        .catch(async (err) => {
          if (entry && typeof entry.handle.isHealthy === "function" && !entry.handle.isHealthy()) {
            await closeSession(entry);
          }
          if (!settled.has(assignmentId)) {
            recordReport(assignmentId, finalReport(null, err), {
              acpSessionId: entry && entry.handle.sessionId,
              sessionKey,
              ...sessionMeta(),
            });
          }
        })
        .finally(async () => {
          active.delete(assignmentId);
          if (ephemeral && entry) await closeSession(entry);
        });
      active.set(assignmentId, { controller, promise, sessionKey, ephemeral });
      return { ok: true, accepted: true, assignmentId, sessionKey };
    };

    const authorized = (req) => {
      const header = String(req.headers.authorization || "");
      const bearer = header.startsWith("Bearer ") ? header.slice(7) : "";
      return bearer === serviceToken;
    };

    const reject = (res) => {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
    };

    const json = (res, status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    const subscribe = async (req, res, since) => {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const sub = { res };
      subscribers.add(sub);
      const remove = () => { subscribers.delete(sub); };
      req.on("close", remove);
      res.on("close", remove);
      res.on("error", remove);
      writeFrame(res, { type: "snapshot", stream: "reports", instanceId: id });
      if (Number.isFinite(since)) {
        try {
          const rows = db.all(
            `SELECT seq, assignment_id, status, summary, acp_session_id, session_key,
                    resumed, session_replaced, created_at
             FROM worker_reports WHERE seq > ? ORDER BY seq`,
            [since],
          );
          for (const row of rows) {
            writeFrame(res, {
              type: "report",
              assignmentId: row.assignment_id,
              seq: row.seq,
              report: {
                status: row.status,
                summary: row.summary,
                acpSessionId: row.acp_session_id || null,
                sessionKey: row.session_key || null,
                resumed: Boolean(row.resumed),
                sessionReplaced: Boolean(row.session_replaced),
                createdAt: row.created_at,
              },
            });
          }
        } catch (err) {
          log(`[${id}] report replay failed: ${(err && err.message) || err}`);
        }
      }
    };

    httpServer = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", `http://${host}`);
      const route = url.pathname;
      if (route === "/health" && req.method === "GET") {
        json(res, 200, {
          ok: true,
          instanceId: id,
          workerId: worker.id,
          features: ["assignments", "reports", "chat", "sessions"],
          running: active.size,
          chatSessions: chatSessions.size,
          sessions: sessions.size,
        });
        return;
      }
      if (!authorized(req)) { reject(res); return; }
      if (route === "/assignments" && req.method === "POST") {
        readBody(req, () => json(res, 413, { ok: false, error: "body too large" })).then(async (body) => {
          if (body == null) return;
          let payload;
          try { payload = JSON.parse(body); } catch (_) { json(res, 400, { ok: false, error: "invalid json" }); return; }
          try {
            const result = await launch(payload);
            json(res, result.ok ? 202 : 400, result);
          } catch (err) {
            json(res, 500, { ok: false, error: (err && err.message) || String(err) });
          }
        });
        return;
      }
      if (route === "/assignments/subscribe" && req.method === "GET") {
        const raw = url.searchParams.get("since");
        const since = raw == null ? NaN : Number(raw);
        subscribe(req, res, since).catch((err) => {
          log(`[${id}] subscribe failed: ${(err && err.stack) || err}`);
          if (!res.headersSent) json(res, 500, { ok: false, error: "subscribe failed" });
        });
        return;
      }
      const cancelMatch = route.match(/^\/assignments\/([^/]+)\/cancel$/);
      if (cancelMatch && req.method === "POST") {
        const entry = active.get(decodeURIComponent(cancelMatch[1]));
        if (!entry) { json(res, 404, { ok: false, error: "assignment not running" }); return; }
        entry.controller.abort();
        json(res, 200, { ok: true, aborted: true });
        return;
      }

      if (route === "/sessions" && req.method === "POST") {
        if (typeof openChat !== "function") {
          json(res, 501, { ok: false, error: "chat sessions are unavailable in this bridge" });
          return;
        }
        readBody(req, () => json(res, 413, { ok: false, error: "body too large" })).then(async (body) => {
          let payload;
          try { payload = body ? JSON.parse(body) : {}; }
          catch (_) { json(res, 400, { ok: false, error: "invalid json" }); return; }
          try {
            const sessionId = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            let instanceWorker = worker;
            if (payload.workspace_id != null || payload.instance != null) {
              instanceWorker = resolveInstance({ workspace_id: payload.workspace_id, instance: payload.instance });
              if (!instanceWorker) {
                json(res, 400, { ok: false, error: "unknown worker instance" });
                return;
              }
            }
            const cwd = resolvePayloadCwd(payload.cwd || instanceWorker.workspace);
            const handle = await openChat({
              worker: instanceWorker,
              cwd,
              onUpdate: (fact) => {
                publish({ type: "chat", sessionId, update: fact });
              },
              logger: { info: () => {}, warn: (...parts) => log(...parts) },
            });
            chatSessions.set(sessionId, handle);
            json(res, 201, {
              ok: true,
              sessionId,
              cwd,
              workspace_id: instanceWorker.workspace_id,
              instance: instanceWorker.instance,
            });
          } catch (err) {
            json(res, 500, { ok: false, error: (err && err.message) || String(err) });
          }
        });
        return;
      }

      const promptMatch = route.match(/^\/sessions\/([^/]+)\/prompt$/);
      if (promptMatch && req.method === "POST") {
        const sessionId = decodeURIComponent(promptMatch[1]);
        const handle = chatSessions.get(sessionId);
        if (!handle) { json(res, 404, { ok: false, error: "chat session not found" }); return; }
        readBody(req, () => json(res, 413, { ok: false, error: "body too large" })).then(async (body) => {
          let payload;
          try { payload = JSON.parse(body); }
          catch (_) { json(res, 400, { ok: false, error: "invalid json" }); return; }
          try {
            const answer = await handle.prompt(String(payload.text || ""));
            publish({ type: "chat_end", sessionId, stopReason: answer.stopReason });
            json(res, 200, { ok: true, stopReason: answer.stopReason });
          } catch (err) {
            json(res, 500, { ok: false, error: (err && err.message) || String(err) });
          }
        });
        return;
      }

      const taskSessionDelete = route.match(/^\/task-sessions\/(.+)$/);
      if (taskSessionDelete && req.method === "DELETE") {
        const sessionKey = decodeURIComponent(taskSessionDelete[1]);
        const closed = await closeSessionByKey(sessionKey);
        json(res, 200, { ok: true, closed, sessionKey });
        return;
      }

      const sessionDelete = route.match(/^\/sessions\/([^/]+)$/);
      if (sessionDelete && req.method === "DELETE") {
        const sessionId = decodeURIComponent(sessionDelete[1]);
        const handle = chatSessions.get(sessionId);
        if (!handle) { json(res, 404, { ok: false, error: "chat session not found" }); return; }
        Promise.resolve()
          .then(() => handle.close())
          .catch(() => {})
          .then(() => {
            chatSessions.delete(sessionId);
            json(res, 200, { ok: true, closed: true });
          });
        return;
      }

      json(res, 404, { ok: false, error: "not found" });
    });

    await new Promise((resolve, rejectListen) => {
      httpServer.once("error", rejectListen);
      httpServer.listen(port, host, () => { httpServer.removeListener("error", rejectListen); resolve(); });
    });
    const address = httpServer.address();
    log(`[${id}] worker bridge on http://${host}:${address.port} (worker ${worker.id})`);
    if (!await sendReady()) log(`[${id}] sd_notify READY was not delivered`);

    const advertisedHost = host === "0.0.0.0" ? "127.0.0.1" : host;
    return {
      id,
      address,
      url: `http://${advertisedHost}:${address.port}`,
      token: serviceToken,
      state: { active, settled, chatSessions },
      stop: cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

export default { startWorkerBridge };
