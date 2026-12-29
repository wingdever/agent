"use strict";

// Profile snapshots: derive a child, freeze a session baseline, restore it later.

import crypto from "crypto";
import { MAIN_PROFILE_ID, clone, isPlainObject } from "./shared.js";
import { emptyProfile, normalizePreloadedSkills, normalizeProfile } from "./normalize.js";

export function deriveChildProfile(parent, {
  id = null,
  name = null,
  autonomy = "autonomous",
} = {}) {
  if (!parent) throw new TypeError("deriveChildProfile requires the initiating profile");
  const p = parent.version === 1 && parent.model && parent.tools
    ? parent
    : normalizeProfile({ id: parent.id || null, source: parent.source || "bot", config: parent.config || parent, files: { config: parent.config || parent, toolsDeclared: false, hooksDeclared: false, instructions: typeof parent.instructions === "string" ? parent.instructions : null }, base: emptyProfile(null, "base") });
  return {
    version: 1,
    id: id || `child:${p.id || MAIN_PROFILE_ID}:${name || "agent"}`,
    source: "child",
    parentId: p.id || MAIN_PROFILE_ID,
    // A child has no default workspace of its own; the delegating call
    // supplies cwd/workspace for that unit of work.
    workspace: "",
    identity: p.identity,
    persona: p.persona,
    instructions: p.instructions,
    model: clone(p.model),
    // Translation is a user-facing hook feature. A child is an internal work
    // unit and does not inherit it unless a caller explicitly opts in later.
    translate: Object.assign({}, clone(p.translate), { enabled: false }),
    tools: clone(p.tools),
    hooks: { mode: "none", entries: [], scope: "tree" },
    permissions: {
      autonomy: autonomy === "default" ? "autonomous" : autonomy,
      tools: clone((p.permissions && p.permissions.tools) || {}),
    },
    meta: {
      name: name || (p.meta && p.meta.name) || p.id || MAIN_PROFILE_ID,
      description: p.meta && p.meta.description || "",
      version: p.meta && p.meta.version || "",
      skills: [],
    },
    config: clone(p.config || {}),
  };
}

export function profileSnapshot(profile) {
  if (!profile) return null;
  const p = profile.version === 1 && profile.model && profile.tools
    ? profile
    : normalizeProfile({ id: profile.id || null, source: profile.source || "bot", config: profile.config || profile, files: { config: profile.config || profile, toolsDeclared: false, hooksDeclared: false, instructions: typeof profile.instructions === "string" ? profile.instructions : null }, base: emptyProfile(null, "base") });
  return {
    version: p.version || 1,
    id: p.id,
    source: p.source,
    parentId: p.parentId,
    workspace: p.workspace || "",
    identity: p.identity,
    persona: p.persona,
    instructions: p.instructions,
    model: clone(p.model),
    translate: clone(p.translate),
    tools: clone(p.tools),
    hooks: clone(p.hooks),
    permissions: clone(p.permissions || { autonomy: "default", tools: {} }),
    workspaceInstructions: p.workspaceInstructions !== false,
    preloadedSkills: normalizePreloadedSkills(p.preloadedSkills),
    meta: clone(p.meta || { name: "", description: "", version: "", skills: [] }),
  };
}

export function profileFromSnapshot(snapshot) {
  if (!snapshot) return null;
  const raw = typeof snapshot === "string" ? readJsonText(snapshot) : snapshot;
  if (!isPlainObject(raw)) return null;
  return normalizeProfile({
    id: raw.id || null,
    source: raw.source || "external",
    parentId: raw.parentId || null,
    config: {
      workspace: raw.workspace,
      identity: raw.identity,
      persona: raw.persona,
      instructions: raw.instructions,
      provider: raw.model && raw.model.provider,
      model: raw.model && raw.model.name,
      effort: raw.model && raw.model.effort,
      stream: raw.model && raw.model.stream,
      reasoningControl: raw.model && raw.model.reasoningControl,
      translate: raw.translate,
      toolsMode: raw.tools && raw.tools.mode,
      tools: raw.tools && raw.tools.names,
      hooksMode: raw.hooks && raw.hooks.mode,
      permissions: raw.permissions,
      workspaceInstructions: raw.workspaceInstructions,
      preloadedSkills: raw.preloadedSkills,
      name: raw.meta && raw.meta.name,
      description: raw.meta && raw.meta.description,
      version: raw.meta && raw.meta.version,
      skills: raw.meta && raw.meta.skills,
    },
    files: { config: {}, toolsDeclared: raw.tools != undefined, hooksDeclared: true, hooks: raw.hooks && raw.hooks.entries, instructions: raw.instructions },
    base: emptyProfile(null, "base"),
  });
}

function readJsonText(text) {
  try { return JSON.parse(text); } catch (_) { return null; }
}

export function profileHash(profile) {
  const snap = profileSnapshot(profile) || {};
  return crypto.createHash("sha256").update(JSON.stringify(snap)).digest("hex");
}

/**
 * Persist the profile baseline for a session. Callers at session-creation
 * boundaries use this so the first turn, a restart and a later wake all read
 * the same snapshot. Failure is surfaced to the caller; a runtime turn may
 * choose to continue because the in-memory profile still applies.
 */
export async function persistSessionProfile(store, sessionId, profile, { source = null } = {}) {
  if (!store || sessionId == null || !profile) return null;
  const snapshot = profileSnapshot(profile);
  if (!snapshot) return null;
  await store.run("session.profile.set", {
    id: sessionId,
    profile_id: profile.id || MAIN_PROFILE_ID,
    profile_source: source || profile.source || "external",
    profile_snapshot: JSON.stringify(snapshot),
    profile_hash: profileHash(profile),
  });
  return snapshot;
}
