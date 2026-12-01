"use strict";

// Resolve the Profile and the effective workspace for one A2A instance.
// A Profile is the class: it supplies identity, model, tools, permissions,
// autonomy, loops, AgentCard metadata and a *default* workspace. An instance
// supplies its own workspace override, exactly like a constructor argument.
//
// docs/runtime/a2a-service.md §4.2, §4.3.

import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "../../lib/paths/index.js";
import { loadAgentProfile } from "../../lib/agent-profile/index.js";

export class A2AProfileError extends Error {
  constructor(message, code = "A2A_PROFILE_INVALID") {
    super(message);
    this.name = "A2AProfileError";
    this.code = code;
  }
}

function resolveDirectory(raw, projectRoot = PROJECT_ROOT) {
  const value = raw == null ? "" : String(raw).trim();
  if (!value) return projectRoot;
  return path.isAbsolute(value) ? value : path.resolve(projectRoot, value);
}

export function resolveA2AWorkspace(instance = {}, profile = null, { projectRoot = PROJECT_ROOT } = {}) {
  // Instance first, then Profile default, then the project root. An instance
  // workspace is a real instance parameter; reading it back into the Profile
  // would confuse the class with the object.
  const explicit = instance.workspace && String(instance.workspace).trim()
    ? resolveDirectory(instance.workspace, projectRoot)
    : null;
  const fallback = profile && profile.workspace && String(profile.workspace).trim()
    ? resolveDirectory(profile.workspace, projectRoot)
    : null;
  const chosen = explicit || fallback || projectRoot;
  let real;
  try {
    real = fs.realpathSync(chosen);
  } catch (error) {
    throw new A2AProfileError(`workspace is not accessible: ${chosen} (${(error && error.message) || error})`, "A2A_WORKSPACE_INVALID");
  }
  let stat;
  try {
    stat = fs.statSync(real);
  } catch (error) {
    throw new A2AProfileError(`workspace is not accessible: ${chosen}`, "A2A_WORKSPACE_INVALID");
  }
  if (!stat.isDirectory()) {
    throw new A2AProfileError(`workspace is not a directory: ${chosen}`, "A2A_WORKSPACE_INVALID");
  }
  return real;
}

export function resolveA2AProfile(instance = {}, {
  profile = null,
  loadProfile = loadAgentProfile,
  projectRoot = PROJECT_ROOT,
  hasInteractionChannel = false,
} = {}) {
  const agent = String(instance.agent || "").trim();
  if (!agent) {
    throw new A2AProfileError("A2A instance has no agent Profile", "A2A_PROFILE_MISSING");
  }
  const loaded = profile || loadProfile(agent);
  const workspace = resolveA2AWorkspace(instance, loaded, { projectRoot });

  // A2A has no remote approval UI in the MVP. `default` means autonomous at
  // the A2A edge; an explicit `supervised` is a configuration error, never
  // silently upgraded to autonomous.
  const configured = loaded.permissions && loaded.permissions.autonomy
    ? String(loaded.permissions.autonomy)
    : "default";
  const autonomy = configured === "default" ? "autonomous" : configured;
  if (autonomy !== "autonomous" && autonomy !== "supervised") {
    throw new A2AProfileError(`unknown autonomy "${configured}"`, "A2A_AUTONOMY_INVALID");
  }
  if (autonomy === "supervised" && !hasInteractionChannel) {
    throw new A2AProfileError(
      "Profile is supervised but this A2A instance has no interaction channel",
      "A2A_SUPERVISED_UNSUPPORTED",
    );
  }

  return {
    profile: loaded,
    profileId: loaded.id,
    profileSource: loaded.source || "bot",
    agent,
    workspace,
    autonomy,
    configuredAutonomy: configured,
  };
}

export default { A2AProfileError, resolveA2AWorkspace, resolveA2AProfile };
