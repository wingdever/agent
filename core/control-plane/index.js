"use strict";

// Management control plane. The RPC handlers remain the domain implementations;
// this layer owns command metadata, actor authorization, confirmation and
// audit. UI/RPC, agent tools and future remote clients are adapters over this
// one invoke path.
//
// Security rules:
//   - actor is injected by the transport/tool adapter, never read from params;
//   - every command has a policy (strict registry fails otherwise);
//   - unknown/unauthorized commands fail before their handler runs;
//   - high-risk commands return a server-issued challenge; the model cannot
//     self-confirm with a boolean.

import crypto from "crypto";
import { validateSchema } from "./../schema.js";
import { policyFor } from "./policy.js";
import { redact } from "./redact.js";
import { rpcError } from "../../lib/rpc-errors.js";

const DEFAULT_TTL_MS = 5 * 60 * 1000;

export const UI_ACTOR = Object.freeze({
  kind: "ui",
  id: "local-ui",
  sessionId: null,
  profileId: null,
  scopes: Object.freeze(["*"]),
  tokenId: null,
});

// The main management profile gets the write scopes needed by G4. It does not
// get interaction/terminal/chat scopes: those stay UI-only by policy.
export const MAIN_AGENT_SCOPES = Object.freeze([
  "control.read",
  "agent.write",
  "channel.write",
  "config.write",
  "permissions.admin",
  "flow.write",
  "router.write",
  "goal.write",
]);

export const SERVICE_SCOPES = Object.freeze([
  "host.session",
  "host.chat",
  "host.interaction",
]);

export function serviceActor({ id = "local-service", scopes = SERVICE_SCOPES } = {}) {
  return {
    kind: "service",
    id,
    sessionId: null,
    profileId: null,
    scopes: [...scopes],
    tokenId: null,
  };
}

export function actorForAgent({ kind = "normal", sessionId = null, profileId = null } = {}) {
  const isMain = kind !== "subagent" && profileId === "main";
  return {
    kind: "agent",
    id: sessionId == null ? "agent:unknown" : "session:" + sessionId,
    sessionId: sessionId == null ? null : String(sessionId),
    profileId: profileId || null,
    scopes: isMain ? [...MAIN_AGENT_SCOPES] : [],
    tokenId: null,
  };
}

export function normalizeActor(actor) {
  if (actor == null) return UI_ACTOR;
  if (!actor || typeof actor !== "object") throw new Error("control actor must be an object");
  if (!["ui", "agent", "remote", "system", "service"].includes(actor.kind)) throw new Error("control actor has invalid kind");
  return {
    kind: actor.kind,
    id: actor.id == null ? "unknown" : String(actor.id),
    sessionId: actor.sessionId == null ? null : String(actor.sessionId),
    profileId: actor.profileId == null ? null : String(actor.profileId),
    scopes: Array.isArray(actor.scopes) ? actor.scopes.filter((scope) => typeof scope === "string") : [],
    tokenId: actor.tokenId == null ? null : String(actor.tokenId),
  };
}

function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + stable(value[key])).join(",") + "}";
}

function paramsHash(params) {
  return crypto.createHash("sha256").update(stable(params == null ? {} : params)).digest("hex");
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function summaryResult(value) {
  if (value === undefined) return null;
  if (typeof value === "string") return value.slice(0, 1000);
  try {
    const text = JSON.stringify(value);
    return text.length > 1200 ? text.slice(0, 1200) + "…" : text;
  } catch (_) {
    return String(value);
  }
}

function publicDescriptor(command, { withParams = false } = {}) {
  const base = {
    name: command.name,
    domain: command.domain,
    summary: command.summary,
    kind: command.kind,
    risk: command.risk,
    scopes: [...command.scopes],
    confirmation: command.confirmation,
    expose: { ...command.expose },
  };
  if (withParams) base.params = command.params;
  return base;
}

export class ControlPlane {
  constructor({ core, rpc, now = () => Date.now() } = {}) {
    if (!core) throw new Error("ControlPlane requires core");
    if (!rpc || typeof rpc.get !== "function") throw new Error("ControlPlane requires an RpcRegistry");
    this.core = core;
    this.rpc = rpc;
    this.now = now;
    this.confirmations = new Map();
  }

  // ---- catalog ----

  catalog(actor, { domain = null, withParams = false } = {}) {
    const who = normalizeActor(actor);
    return [...this.rpc.commands.values()]
      .filter((command) => this.visible(command, who))
      .filter((command) => !domain || command.domain === domain)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((command) => publicDescriptor(command, { withParams }));
  }

  describe(actor, name) {
    const who = normalizeActor(actor);
    const command = this.rpc.get(name);
    if (!this.visible(command, who)) throw new Error("control command not visible to this actor: " + name);
    return publicDescriptor(command, { withParams: true });
  }

  visible(command, actor) {
    if (!command || !command.expose || command.expose[actor.kind] !== true) return false;
    return this.scopeCovered(command, actor);
  }

  scopeCovered(command, actor) {
    const scopes = actor.scopes || [];
    if (scopes.includes("*")) return true;
    return command.scopes.every((scope) => scopes.includes(scope));
  }

  authorize(command, actor) {
    if (!command.expose || command.expose[actor.kind] !== true) {
      throw new Error("control command not exposed to this actor: " + command.name);
    }
    if (!this.scopeCovered(command, actor)) {
      throw rpcError("permission_denied", "control scope denied for " + command.name + " (requires " + command.scopes.join(", ") + ")");
    }
    return true;
  }

  // ---- invocation ----

  async invoke(name, params, options = {}) {
    const command = this.rpc.get(name);
    const actor = normalizeActor(options.actor);
    const value = params == null ? {} : params;

    const violations = validateSchema(command.params, value, { noun: "params" });
    if (violations.length > 0) throw rpcError("invalid_params", "invalid params: " + violations.join("; "));

    try {
      this.authorize(command, actor);
    } catch (error) {
      await this.audit(command, actor, value, { status: "denied", error: error.message });
      throw error;
    }

    if (options.confirmationId) {
      const entry = this.take(options.confirmationId, actor);
      if (entry.command !== command.name) throw new Error("confirmation does not match command");
      if (entry.paramsHash !== paramsHash(value)) throw new Error("confirmation does not match params");
      return this.execute(command, value, actor, { ...options, confirmationId: options.confirmationId });
    }

    if (options.dryRun) {
      const preview = this.preview(command, value, actor);
      if (command.confirmation !== "none" && !options.skipConfirmation) {
        const challenge = this.createChallenge(command, value, actor, options);
        return {
          status: "preview",
          command: command.name,
          summary: command.summary,
          preview,
          confirmationId: challenge.id,
          expiresAt: challenge.expiresAt,
        };
      }
      return { status: "preview", command: command.name, summary: command.summary, preview };
    }

    if (command.confirmation !== "none" && !options.skipConfirmation) {
      const challenge = this.createChallenge(command, value, actor, options);
      await this.audit(command, actor, value, { status: "confirmation_required" });
      return {
        status: "confirmation_required",
        command: command.name,
        summary: command.summary,
        preview: challenge.preview,
        confirmationId: challenge.id,
        expiresAt: challenge.expiresAt,
      };
    }

    return this.execute(command, value, actor, options);
  }

  async execute(command, params, actor, options = {}) {
    try {
      const result = await command.handler(this.core, params, {
        actor,
        uiId: options.uiId || null,
        onEvent: typeof options.onEvent === "function" ? options.onEvent : () => {},
        onCancel: typeof options.onCancel === "function" ? options.onCancel : () => {},
      });
      await this.audit(command, actor, params, { status: "ok", result, confirmationId: options.confirmationId });
      return result;
    } catch (error) {
      await this.audit(command, actor, params, { status: "failed", error: error && error.message ? error.message : String(error), confirmationId: options.confirmationId });
      throw error;
    }
  }

  preview(command, params, actor) {
    return {
      command: command.name,
      summary: command.summary,
      kind: command.kind,
      risk: command.risk,
      params: redact(params, command.audit && command.audit.redact),
      actor: { kind: actor.kind, id: actor.id, profileId: actor.profileId },
    };
  }

  createChallenge(command, params, actor, options = {}) {
    const id = crypto.randomUUID();
    const entry = {
      id,
      command: command.name,
      paramsHash: paramsHash(params),
      params: clone(params),
      actor: { kind: actor.kind, id: actor.id, sessionId: actor.sessionId, profileId: actor.profileId },
      preview: this.preview(command, params, actor),
      expiresAt: this.now() + DEFAULT_TTL_MS,
    };
    this.confirmations.set(id, entry);
    return { ...entry, params: undefined };
  }

  take(id, actor) {
    const key = String(id || "");
    const entry = this.confirmations.get(key);
    if (!entry) throw new Error("unknown or already consumed confirmation");
    if (entry.expiresAt <= this.now()) {
      this.confirmations.delete(key);
      throw new Error("confirmation expired");
    }
    if (entry.actor.kind !== actor.kind || entry.actor.id !== actor.id) {
      throw new Error("confirmation belongs to another actor");
    }
    this.confirmations.delete(key);
    return entry;
  }

  async confirm(id, actor) {
    const entry = this.take(id, normalizeActor(actor));
    const command = this.rpc.get(entry.command);
    this.authorize(command, normalizeActor(actor));
    return this.execute(command, entry.params, normalizeActor(actor), { confirmationId: entry.id });
  }

  // ---- audit ----

  async audit(command, actor, params, { status, error = null, result = null, confirmationId = null } = {}) {
    const mode = command.audit && command.audit.mode;
    if (!mode || mode === "none") return null;
    const repo = this.core && this.core.store && this.core.store.repos && this.core.store.repos.control;
    if (!repo) return null;
    const row = {
      actor_kind: actor.kind,
      actor_id: actor.id,
      session_id: actor.sessionId == null ? null : String(actor.sessionId),
      profile_id: actor.profileId,
      command: command.name,
      kind: command.kind,
      risk: command.risk,
      params_json: JSON.stringify(redact(params, command.audit && command.audit.redact)),
      status,
      error: error == null ? null : String(error).slice(0, 2000),
      result_summary: summaryResult(result),
      confirmation_id: confirmationId,
    };
    try {
      return await repo.recordAudit(row);
    } catch (e) {
      // Auditing must not turn a completed management operation into a failure.
      // The failure is still visible on stderr and can be fixed by the storage
      // owner; the operation result is already authoritative.
      console.warn("[control-plane] audit write failed: " + ((e && e.message) || e));
      return null;
    }
  }

  async history(actor, { limit = 50 } = {}) {
    const who = normalizeActor(actor);
    if (!this.scopeCovered({ scopes: ["control.read"] }, who)) throw new Error("control scope denied for control.history");
    const repo = this.core && this.core.store && this.core.store.repos && this.core.store.repos.control;
    if (!repo) return [];
    return repo.listAudit({ limit });
  }

  // ---- adapter convenience ----
  actorForAgent(args) {
    return actorForAgent(args);
  }
}

export default { ControlPlane, UI_ACTOR, MAIN_AGENT_SCOPES, SERVICE_SCOPES, serviceActor, actorForAgent, normalizeActor };

export { policyFor, COMMAND_POLICIES } from "./policy.js";
