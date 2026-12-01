"use strict";

// In-process ACP backend. Tests and the legacy `createAcpServer({ core })`
// path use this; production `acp-bridge.js` uses the HTTP HostClient instead.
// Keeping the direct path here lets the protocol adapter stay backend-agnostic
// without hiding the fact that direct mode is still a second core/store user.

import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { loadMainProfile, persistSessionProfile } from "../../lib/agent-profile/index.js";

function invalid(message) {
  const error = new Error(message);
  error.code = "invalid_params";
  return error;
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

async function canonicalDirectory(cwd) {
  if (!isNonEmptyString(cwd) || !path.isAbsolute(cwd)) {
    throw invalid("cwd must be an absolute path");
  }
  let resolved;
  try {
    resolved = await realpath(cwd);
  } catch (err) {
    throw invalid("cwd is not accessible: " + (err.message || String(err)));
  }
  const info = await stat(resolved);
  if (!info.isDirectory()) throw invalid("cwd must be a directory");
  return resolved;
}

async function workspaceCwd(workspace) {
  if (!workspace || !isNonEmptyString(workspace.folder_path)) return null;
  const raw = path.resolve(workspace.folder_path);
  try {
    return await realpath(raw);
  } catch (_) {
    return raw;
  }
}

function sessionView(row, cwd) {
  return {
    sessionId: String(row.id),
    cwd,
    title: row.name || null,
    updatedAt: row.updated_at || null,
  };
}

export function createDirectBackend(core, { logger = console } = {}) {
  if (!core) throw new Error("createDirectBackend requires core");

  async function ensureWorkspace(cwd) {
    const rows = await core.store.run("workspace.list", {});
    const found = (rows || []).find((row) => row.folder_path === cwd);
    if (found) return found;
    return core.store.run("workspace.create", {
      folder_path: cwd,
      folder_name: path.basename(cwd) || cwd,
    });
  }

  async function createSession({ cwd, title } = {}) {
    const folder = await canonicalDirectory(cwd);
    const workspace = await ensureWorkspace(folder);
    const row = await core.store.run("session.create", {
      workspace_id: workspace.id,
      kind: "normal",
      name: title || ("ACP " + path.basename(folder)),
      description: "ACP session at " + folder,
      activity: "coding",
    });
    try {
      await persistSessionProfile(core.store, row.id, loadMainProfile(), { source: "external" });
    } catch (error) {
      logger.warn?.("[profile] ACP session snapshot failed: " + ((error && error.message) || error));
    }
    return sessionView(row, folder);
  }

  async function listSessions({ cwd } = {}) {
    const filter = cwd ? await canonicalDirectory(cwd) : null;
    const rows = await core.store.run("session.list", {});
    const result = [];
    for (const row of rows || []) {
      if (row.kind && row.kind !== "normal") continue;
      const workspace = await core.store.run("workspace.get", { id: row.workspace_id }).catch(() => null);
      const folder = await workspaceCwd(workspace);
      if (filter && folder !== filter) continue;
      result.push(sessionView(row, folder || process.cwd()));
    }
    return result;
  }

  async function getSession({ sessionId, cwd } = {}) {
    const id = Number(sessionId);
    if (!Number.isInteger(id)) throw invalid("sessionId is required");
    const folder = await canonicalDirectory(cwd);
    const row = await core.store.run("session.get", { id }).catch(() => null);
    if (!row) throw invalid("session not found: " + sessionId);
    if (row.kind && row.kind !== "normal") throw invalid("only normal sessions can be resumed");
    const workspace = await core.store.run("workspace.get", { id: row.workspace_id }).catch(() => null);
    const actual = await workspaceCwd(workspace);
    if (!actual || actual !== folder) {
      throw invalid("session cwd does not match the requested cwd");
    }
    return sessionView(row, actual);
  }

  async function closeSession({ sessionId } = {}) {
    const id = Number(sessionId);
    if (!Number.isInteger(id)) return { closed: false };
    const closed = core.agent.agents?.().dispose?.(id) === true;
    return { closed };
  }

  async function prompt({ sessionId, text, onEvent, onCancel } = {}) {
    const id = Number(sessionId);
    if (!Number.isInteger(id)) throw invalid("unknown session: " + sessionId);
    if (!isNonEmptyString(text)) throw invalid("prompt text is empty");
    const agent = await core.agent.getOrCreate(id);
    if (agent.inTurn?.() === true) throw invalid("a prompt turn is already active");
    let done = false;
    if (typeof onCancel === "function") {
      onCancel(() => {
        if (!done) agent.interrupt();
      });
    }
    try {
      return await core.agent.chat({
        sessionId: id,
        messages: [{ role: "user", content: text }],
        inputSource: "acp",
        stream: true,
        onEvent,
      });
    } finally {
      done = true;
    }
  }

  async function cancel({ sessionId } = {}) {
    const id = Number(sessionId);
    if (!Number.isInteger(id)) return { cancelled: false };
    const agent = core.agent.get(id);
    if (!agent) return { cancelled: false };
    return { cancelled: agent.interrupt() === true };
  }

  async function respond({ id, kind, decision, answers, payload } = {}) {
    if (id == null) return { answered: false };
    if (kind === "approval") {
      return { answered: core.interactions.approve(id, decision) === true };
    }
    if (kind === "question") {
      return { answered: core.interactions.answerQuestions(id, Array.isArray(answers) ? answers : []) === true };
    }
    if (kind === "planReview") {
      return { answered: core.interactions.answerPlanReview(id, payload || {}) === true };
    }
    if (kind === "userJob") {
      return { answered: core.interactions.answerUserJob(id, payload || {}) === true };
    }
    throw invalid("unknown interaction kind: " + kind);
  }

  return {
    kind: "direct",
    canonicalDirectory,
    createSession,
    listSessions,
    getSession,
    closeSession,
    prompt,
    cancel,
    respond,
  };
}

export default createDirectBackend;
