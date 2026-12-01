"use strict";

// Core-side A2A context binder. A2A Task owns contextId; core owns the mapping
// contextId → sessionId. The session is created once per context with the
// instance's effective workspace, and the Profile snapshot is persisted before
// the task can run. Core never writes A2A Task rows.
//
// docs/runtime/a2a-service.md §4.4, §9.

import path from "node:path";
import { persistSessionProfile } from "../../lib/agent-profile/index.js";

export class A2ABindError extends Error {
  constructor(message, code = "A2A_BIND_FAILED") {
    super(message);
    this.name = "A2ABindError";
    this.code = code;
  }
}

async function ensureWorkspace(store, folder) {
  const rows = await store.run("workspace.list", {});
  const hit = (rows || []).find((row) => row.folder_path === folder);
  if (hit) return hit;
  return store.run("workspace.create", {
    folder_path: folder,
    folder_name: path.basename(folder) || folder,
  });
}

async function createSession(store, { instanceId, contextId, workspace, profile }) {
  const ws = await ensureWorkspace(store, workspace);
  const shortContext = String(contextId || "").slice(0, 48);
  const session = await store.run("session.create", {
    workspace_id: ws.id,
    kind: "normal",
    name: `A2A ${instanceId} ${shortContext}`.trim(),
    description: `A2A context ${shortContext} under ${workspace}`,
    activity: "coding",
  });
  // The snapshot carries the Profile's default workspace, not this instance's
  // effective one. The effective workspace lives on the session row only.
  await persistSessionProfile(store, session.id, profile, { source: "a2a" });
  return { session, workspace: ws };
}

/**
 * Bind a context to a session, creating both on first use.
 * @returns {Promise<{contextId: string, sessionId: number, workspace: string, session: Object}>}
 */
export async function bindA2AContext(core, { instanceId, contextId, workspace, profile } = {}) {
  if (!core || !core.store) throw new A2ABindError("core.store is required");
  if (!instanceId) throw new A2ABindError("instanceId is required");
  if (!contextId) throw new A2ABindError("contextId is required");
  if (!profile) throw new A2ABindError("profile is required");
  if (!workspace) throw new A2ABindError("workspace is required", "A2A_WORKSPACE_INVALID");

  const existing = await core.store.run("a2aContext.get", { context_id: String(contextId) }).catch(() => null);
  if (existing) {
    if (existing.instanceId !== instanceId) {
      throw new A2ABindError(`context belongs to instance "${existing.instanceId}"`, "A2A_CONTEXT_INSTANCE_MISMATCH");
    }
    const session = await core.store.run("session.get", { id: existing.sessionId }).catch(() => null);
    if (!session) throw new A2ABindError(`session ${existing.sessionId} for context ${contextId} is missing`);
    const ws = await core.store.run("workspace.get", { id: session.workspace_id }).catch(() => null);
    return {
      contextId: String(contextId),
      sessionId: Number(session.id),
      workspace: ws ? ws.folder_path : workspace,
      session,
      existing: true,
    };
  }

  const created = await createSession(core.store, { instanceId, contextId, workspace, profile });
  const context = await core.store.run("a2aContext.getOrCreate", {
    context_id: String(contextId),
    instance_id: instanceId,
    session_id: created.session.id,
  });
  if (context.instanceId !== instanceId || Number(context.sessionId) !== Number(created.session.id)) {
    // A concurrent binder won the race. Reuse its session only if it is valid;
    // otherwise surface the mismatch rather than running a turn in the wrong
    // workspace.
    const session = await core.store.run("session.get", { id: context.sessionId }).catch(() => null);
    if (!session) throw new A2ABindError("context was bound to a missing session", "A2A_BIND_RACE");
    const ws = await core.store.run("workspace.get", { id: session.workspace_id }).catch(() => null);
    return {
      contextId: String(contextId),
      sessionId: Number(session.id),
      workspace: ws ? ws.folder_path : workspace,
      session,
      existing: true,
      raced: true,
    };
  }
  return {
    contextId: String(contextId),
    sessionId: Number(created.session.id),
    workspace: created.workspace.folder_path,
    session: created.session,
    existing: false,
  };
}

export default { A2ABindError, bindA2AContext };
