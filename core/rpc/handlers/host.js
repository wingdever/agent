"use strict";

// Host service API for external adapters. These commands are not the UI's
// private chat/session commands: they are protocol-neutral, expose only to the
// `service` actor, and are backed by the same AgentRuntime/store/interaction
// services the UI uses. ACP's HTTP bridge is the first consumer.

import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { loadMainProfile, persistSessionProfile } from "../../../lib/agent-profile/index.js";
import { resolveWorkspaceFolder } from "../../context/index.js";

const anyId = { oneOf: [{ type: "string" }, { type: "number" }] };
const cwdParam = { type: "string" };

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
  } catch (error) {
    throw invalid("cwd is not accessible: " + ((error && error.message) || String(error)));
  }
  const info = await stat(resolved);
  if (!info.isDirectory()) throw invalid("cwd must be a directory");
  return resolved;
}

async function workspaceCwd(row) {
  if (!row || !isNonEmptyString(row.folder_path)) return null;
  const raw = path.resolve(row.folder_path);
  const resolved = resolveWorkspaceFolder(row.folder_path) || raw;
  try {
    return await realpath(resolved);
  } catch (_) {
    return resolved;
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

async function ensureWorkspace(core, cwd) {
  const rows = await core.store.run("workspace.list", {});
  for (const row of rows || []) {
    if (await workspaceCwd(row) === cwd) return row;
  }
  return core.store.run("workspace.create", {
    folder_path: cwd,
    folder_name: path.basename(cwd) || cwd,
  });
}

async function createSession(core, { cwd, title } = {}) {
  const folder = await canonicalDirectory(cwd);
  const workspace = await ensureWorkspace(core, folder);
  const row = await core.store.run("session.create", {
    workspace_id: workspace.id,
    kind: "normal",
    name: title || ("Service session at " + path.basename(folder)),
    description: "Host session at " + folder,
    activity: "coding",
  });
  try {
    await persistSessionProfile(core.store, row.id, loadMainProfile(), { source: "external" });
  } catch (error) {
    console.warn("[host] session profile snapshot failed: " + ((error && error.message) || error));
  }
  return sessionView(row, folder);
}

async function listSessions(core, { cwd } = {}) {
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

async function getSession(core, { sessionId, cwd } = {}) {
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

async function closeSession(core, { sessionId } = {}) {
  const id = Number(sessionId);
  if (!Number.isInteger(id)) return { closed: false };
  return { closed: core.agent.agents?.().dispose?.(id) === true };
}

async function chat(core, { sessionId, text, model, effort } = {}, { onEvent, onCancel } = {}) {
  const id = Number(sessionId);
  if (!Number.isInteger(id)) throw invalid("sessionId is required");
  if (!isNonEmptyString(text)) throw invalid("text is required");
  const agent = await core.agent.getOrCreate(id);
  if (agent.inTurn()) throw invalid("session is already running a turn");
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
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
    });
  } finally {
    done = true;
  }
}

async function cancel(core, { sessionId } = {}) {
  const id = Number(sessionId);
  if (!Number.isInteger(id)) return { cancelled: false };
  const agent = core.agent.get(id);
  if (!agent) return { cancelled: false };
  return { cancelled: agent.interrupt() === true };
}

async function respond(core, { id, kind, decision, answers, payload } = {}) {
  if (id == null) throw invalid("interaction id is required");
  if (kind === "approval") {
    if (decision !== "approve" && decision !== "deny") throw invalid("decision must be approve or deny");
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

export default function defineHostCommands(rpc) {
  rpc.define({
    name: "host.session.create",
    params: {
      type: "object",
      properties: { cwd: cwdParam, title: { type: "string" } },
      required: ["cwd"],
      additionalProperties: false,
    },
    handler: (core, params) => createSession(core, params),
  });

  rpc.define({
    name: "host.session.list",
    params: {
      type: "object",
      properties: { cwd: cwdParam },
      additionalProperties: false,
    },
    handler: async (core, params) => ({ sessions: await listSessions(core, params) }),
  });

  rpc.define({
    name: "host.session.get",
    params: {
      type: "object",
      properties: { sessionId: anyId, cwd: cwdParam },
      required: ["sessionId", "cwd"],
      additionalProperties: false,
    },
    handler: (core, params) => getSession(core, params),
  });

  rpc.define({
    name: "host.session.close",
    params: {
      type: "object",
      properties: { sessionId: anyId },
      required: ["sessionId"],
      additionalProperties: false,
    },
    handler: (core, params) => closeSession(core, params),
  });

  rpc.define({
    name: "host.chat",
    params: {
      type: "object",
      properties: {
        sessionId: anyId,
        text: { type: "string" },
        model: { type: "string" },
        effort: { oneOf: [{ type: "string" }, { type: "null" }] },
      },
      required: ["sessionId", "text"],
      additionalProperties: false,
    },
    streaming: true,
    handler: (core, params, context) => chat(core, params, context),
  });

  rpc.define({
    name: "host.chat.cancel",
    params: {
      type: "object",
      properties: { sessionId: anyId },
      required: ["sessionId"],
      additionalProperties: false,
    },
    handler: (core, params) => cancel(core, params),
  });

  rpc.define({
    name: "host.interaction.respond",
    params: {
      type: "object",
      properties: {
        id: anyId,
        kind: { enum: ["approval", "question", "planReview", "userJob"] },
        decision: { enum: ["approve", "deny"] },
        answers: { type: "array", items: { type: "object" } },
        payload: { type: "object" },
      },
      required: ["id", "kind"],
      additionalProperties: false,
    },
    handler: (core, params) => respond(core, params),
  });
}
