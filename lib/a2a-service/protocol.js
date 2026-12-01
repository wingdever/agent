"use strict";

// A2A protocol semantics without any core dependency. The service owns Task
// state; a core attaches later and claims the task over HTTP. This module never
// calls an Agent, creates a session, or imports core/.
//
// docs/runtime/a2a-service.md §1.1, §4.1, §5, §6, §7.

import crypto from "node:crypto";

export const A2A_ERROR = {
  TASK_NOT_FOUND: -32001,
  TASK_NOT_CANCELABLE: -32002,
  TASK_ALREADY_ACTIVE: -32003,
  TASK_NOT_RESUMABLE: -32004,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
};

export class A2AError extends Error {
  constructor(code, message, data = null) {
    super(message);
    this.name = "A2AError";
    this.code = Number(code);
    this.data = data;
  }
}

export class A2AConflict extends Error {
  constructor(message = "task lease conflict", task = null) {
    super(message);
    this.name = "A2AConflict";
    this.task = task;
  }
}

const TERMINAL = new Set(["COMPLETED", "FAILED", "CANCELED", "REJECTED"]);
const PUBLIC_STATE = {
  SUBMITTED: "TASK_STATE_SUBMITTED",
  WORKING: "TASK_STATE_WORKING",
  COMPLETED: "TASK_STATE_COMPLETED",
  FAILED: "TASK_STATE_FAILED",
  CANCELED: "TASK_STATE_CANCELED",
  REJECTED: "TASK_STATE_REJECTED",
};
const INTERNAL_STATE = Object.fromEntries(Object.entries(PUBLIC_STATE).map(([key, value]) => [value, key]));

export function internalState(value) {
  const raw = String(value || "").toUpperCase();
  if (INTERNAL_STATE[raw]) return INTERNAL_STATE[raw];
  if (raw.startsWith("TASK_STATE_")) return raw.slice("TASK_STATE_".length);
  return raw;
}

function nowIso() {
  return new Date().toISOString();
}

function textFromParts(parts) {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new A2AError(A2A_ERROR.INVALID_PARAMS, "message.parts must contain at least one text part");
  }
  const texts = [];
  for (const part of parts) {
    if (!part || typeof part !== "object") {
      throw new A2AError(A2A_ERROR.INVALID_PARAMS, "message.parts must contain objects");
    }
    if (typeof part.text === "string" && (part.kind == null || part.kind === "text")) {
      texts.push(part.text);
    } else {
      throw new A2AError(A2A_ERROR.INVALID_PARAMS, "this agent only accepts text parts");
    }
  }
  const text = texts.join("\n").trim();
  if (!text) throw new A2AError(A2A_ERROR.INVALID_PARAMS, "message text is empty");
  return text;
}

function messageJson(message) {
  if (!message) return null;
  return {
    messageId: message.messageId,
    taskId: message.taskId || null,
    role: "ROLE_USER",
    parts: Array.isArray(message.parts) ? message.parts : [],
  };
}

export function taskToJson(task, { includeHistory = true } = {}) {
  if (!task) return null;
  const out = {
    id: task.taskId,
    contextId: task.contextId,
    status: {
      state: PUBLIC_STATE[task.state] || task.state,
      timestamp: task.updatedAt || nowIso(),
    },
  };
  if (task.error) out.status.message = {
    role: "ROLE_AGENT",
    parts: [{ kind: "text", text: String(task.error.message || task.error) }],
  };
  if (includeHistory) {
    const input = task.input && typeof task.input === "object" ? task.input : {};
    const history = Array.isArray(input.messages) ? input.messages : (input.message ? [input.message] : []);
    if (history.length) out.history = history.map(messageJson).filter(Boolean);
  }
  if (task.artifacts && task.artifacts.length) out.artifacts = task.artifacts;
  return out;
}

function cardSkill(skill) {
  return {
    id: String(skill.id || ""),
    name: String(skill.name || skill.id || ""),
    description: String(skill.description || ""),
    tags: Array.isArray(skill.tags) ? skill.tags.slice() : [],
    examples: Array.isArray(skill.examples) ? skill.examples.slice() : [],
    inputModes: Array.isArray(skill.inputModes) ? skill.inputModes.slice() : ["text/plain"],
    outputModes: Array.isArray(skill.outputModes) ? skill.outputModes.slice() : ["text/plain"],
  };
}

/**
 * One instance's protocol surface. A service instance is exactly one A2A
 * instance, so task ownership checks are local rather than a store lookup.
 */
export class A2AProtocolService {
  constructor({ instance, taskStore, profile = null, tokenRequired = false, logger = null } = {}) {
    if (!instance || !instance.id) throw new TypeError("A2AProtocolService needs instance");
    if (!taskStore) throw new TypeError("A2AProtocolService needs taskStore");
    this.instance = instance;
    this.taskStore = taskStore;
    this.profile = profile;
    this.tokenRequired = Boolean(tokenRequired);
    this.logger = logger || (() => {});
    this.baseUrl = "";
  }

  setBaseUrl(baseUrl) {
    this.baseUrl = String(baseUrl || "").replace(/\/+$/, "");
  }

  agentCard({ baseUrl = this.baseUrl, tokenRequired = this.tokenRequired } = {}) {
    const base = String(baseUrl || "").replace(/\/+$/, "");
    const url = base ? `${base}/a2a/${this.instance.id}` : `/a2a/${this.instance.id}`;
    const meta = (this.profile && this.profile.meta) || {};
    const skills = Array.isArray(meta.skills) ? meta.skills : [];
    const card = {
      name: String(meta.name || ""),
      description: String(meta.description || ""),
      version: String(meta.version || ""),
      supportedInterfaces: [{
        url,
        protocolBinding: "JSONRPC",
        protocolVersion: "1.0.1",
      }],
      capabilities: {
        streaming: false,
        pushNotifications: false,
        extendedAgentCard: false,
      },
      defaultInputModes: ["text/plain"],
      defaultOutputModes: ["text/plain"],
      // Empty is the honest default. Never invent a `chat` skill to make the
      // card look complete.
      skills: skills.map(cardSkill),
    };
    if (tokenRequired) {
      card.securitySchemes = { bearer: { type: "http", scheme: "bearer" } };
      card.securityRequirements = [{ bearer: [] }];
    }
    return card;
  }

  _requireTask(taskId) {
    const task = this.taskStore.getTask(String(taskId || ""));
    if (!task || task.instanceId !== this.instance.id) {
      throw new A2AError(A2A_ERROR.TASK_NOT_FOUND, `task not found: ${taskId}`);
    }
    return task;
  }

  _validateSkill(skill) {
    const requested = String(skill || "").trim();
    const skills = (this.profile && this.profile.meta && this.profile.meta.skills) || [];
    if (!requested) return "";
    if (!Array.isArray(skills) || !skills.some((entry) => String(entry.id || "") === requested)) {
      throw new A2AError(A2A_ERROR.INVALID_PARAMS, `unknown skill: ${requested}`);
    }
    return requested;
  }

  async sendMessage(params = {}) {
    const message = params.message;
    if (!message || typeof message !== "object") {
      throw new A2AError(A2A_ERROR.INVALID_PARAMS, "params.message is required");
    }
    const messageId = String(message.messageId || "").trim();
    if (!messageId) throw new A2AError(A2A_ERROR.INVALID_PARAMS, "message.messageId is required");
    const role = message.role == null ? "ROLE_USER" : String(message.role);
    if (role !== "ROLE_USER" && role !== "user") {
      throw new A2AError(A2A_ERROR.INVALID_PARAMS, "message.role must be ROLE_USER");
    }
    // messageId is the retry key. A duplicate returns the task that already
    // owns it before re-validating the payload, so a retry is not rejected
    // for a part shape the original request already accepted.
    const seen = this.taskStore.findTaskByMessageId(messageId);
    if (seen) return { task: taskToJson(seen), duplicate: true };

    const text = textFromParts(message.parts);
    const parts = message.parts.map((part) => ({ kind: "text", text: String(part.text) }));

    const metadata = message.metadata || params.metadata || {};
    const skill = this._validateSkill(metadata.skill);

    let task = null;
    if (message.taskId) {
      task = this._requireTask(message.taskId);
      if (message.contextId && String(message.contextId) !== task.contextId) {
        throw new A2AError(A2A_ERROR.INVALID_PARAMS, "contextId does not match task");
      }
      if (TERMINAL.has(task.state)) {
        throw new A2AError(A2A_ERROR.TASK_NOT_RESUMABLE, `task is ${task.state}`);
      }
      if (task.state === "WORKING") {
        throw new A2AError(A2A_ERROR.TASK_ALREADY_ACTIVE, "task is already running");
      }
      const other = this.taskStore.findActiveTaskByContext(task.contextId, { excludeTaskId: task.taskId });
      if (other) throw new A2AError(A2A_ERROR.TASK_ALREADY_ACTIVE, "context already has an active task");
      try {
        task = this.taskStore.appendMessageToTask({
          taskId: task.taskId,
          onlySubmitted: true,
          message: { messageId, role: "user", parts, createdAt: nowIso() },
        });
      } catch (error) {
        if (error && error.code === "DUPLICATE_MESSAGE") {
          const again = this.taskStore.findTaskByMessageId(messageId);
          if (again) return { task: taskToJson(again), duplicate: true };
        }
        if (error && error.code === "TASK_NOT_RESUMABLE") {
          throw new A2AError(A2A_ERROR.TASK_NOT_RESUMABLE, "task is no longer resumable");
        }
        throw error;
      }
      this.taskStore.appendEvent("task.submitted", task);
    } else {
      const contextId = String(message.contextId || `ctx-${crypto.randomUUID()}`);
      const active = this.taskStore.findActiveTaskByContext(contextId);
      if (active) {
        throw new A2AError(A2A_ERROR.TASK_ALREADY_ACTIVE, "context already has an active task");
      }
      const taskId = `a2a-${crypto.randomUUID()}`;
      const inputMessage = { messageId, role: "ROLE_USER", parts };
      try {
        task = this.taskStore.createTaskWithMessage({
          task: {
            taskId,
            instanceId: this.instance.id,
            contextId,
            skill,
            state: "SUBMITTED",
            input: { messages: [inputMessage], metadata },
            artifacts: [],
          },
          message: { messageId, role: "user", parts, createdAt: nowIso() },
        });
      } catch (error) {
        if (error && error.code === "DUPLICATE_MESSAGE") {
          const again = this.taskStore.findTaskByMessageId(messageId);
          if (again) return { task: taskToJson(again), duplicate: true };
        }
        throw error;
      }
      this.taskStore.appendEvent("task.submitted", task);
    }

    const returnImmediately = Boolean(params.configuration && params.configuration.returnImmediately === true);
    if (returnImmediately) return { task: taskToJson(task) };
    const settled = await this.taskStore.waitForSettlement(task.taskId, this.instance.requestTimeoutMs);
    return { task: taskToJson(settled || task) };
  }

  getTask({ taskId } = {}) {
    if (!taskId) throw new A2AError(A2A_ERROR.INVALID_PARAMS, "taskId is required");
    const task = this._requireTask(taskId);
    return { task: taskToJson(task) };
  }

  listTasks({ contextId = null, state = null } = {}) {
    const tasks = this.taskStore.listTasks({
      contextId: contextId ? String(contextId) : null,
      state: state ? internalState(String(state)) : null,
    });
    return { tasks: tasks.filter((task) => task.instanceId === this.instance.id).map((task) => taskToJson(task)) };
  }

  cancelTask({ taskId } = {}) {
    if (!taskId) throw new A2AError(A2A_ERROR.INVALID_PARAMS, "taskId is required");
    const task = this._requireTask(taskId);
    if (TERMINAL.has(task.state)) {
      throw new A2AError(A2A_ERROR.TASK_NOT_CANCELABLE, `task is already ${task.state}`);
    }
    const result = this.taskStore.cancelTask(task.taskId);
    if (!result.applied) {
      throw new A2AError(A2A_ERROR.TASK_NOT_CANCELABLE, `task is already ${result.task ? result.task.state : "terminal"}`);
    }
    return { task: taskToJson(result.task) };
  }

  claim({ taskId, owner = "core", ttlMs = this.instance.leaseTtlMs } = {}) {
    if (!taskId) throw new A2AError(A2A_ERROR.INVALID_PARAMS, "taskId is required");
    const task = this._requireTask(taskId);
    const result = this.taskStore.claimTask({ taskId: task.taskId, owner, ttlMs });
    if (result.missing) throw new A2AError(A2A_ERROR.TASK_NOT_FOUND, `task not found: ${taskId}`);
    if (!result.applied) throw new A2AConflict("task is not claimable", result.task);
    return { task: result.task, leaseToken: result.leaseToken };
  }

  heartbeat({ taskId, leaseToken, ttlMs = this.instance.leaseTtlMs } = {}) {
    if (!taskId || !leaseToken) throw new A2AError(A2A_ERROR.INVALID_PARAMS, "taskId and leaseToken are required");
    const task = this._requireTask(taskId);
    const result = this.taskStore.heartbeatTask({ taskId: task.taskId, leaseToken, ttlMs });
    if (result.missing) throw new A2AError(A2A_ERROR.TASK_NOT_FOUND, `task not found: ${taskId}`);
    if (!result.applied) throw new A2AConflict("task lease is no longer owned", result.task);
    return { task: result.task };
  }

  result({ taskId, leaseToken, state = "COMPLETED", artifacts = [], error = null } = {}) {
    if (!taskId || !leaseToken) throw new A2AError(A2A_ERROR.INVALID_PARAMS, "taskId and leaseToken are required");
    const normalized = internalState(state);
    if (normalized !== "COMPLETED" && normalized !== "FAILED" && normalized !== "REJECTED") {
      throw new A2AError(A2A_ERROR.INVALID_PARAMS, `invalid terminal state: ${state}`);
    }
    const task = this._requireTask(taskId);
    const result = this.taskStore.settleTask({ taskId: task.taskId, leaseToken, state: normalized, artifacts, error });
    if (result.missing) throw new A2AError(A2A_ERROR.TASK_NOT_FOUND, `task not found: ${taskId}`);
    if (result.ignored) return { task: result.task, ignored: true };
    if (!result.applied) throw new A2AConflict("task lease is no longer owned", result.task);
    return { task: result.task };
  }

  sweep() {
    const leases = this.taskStore.expireLeases();
    const submitted = this.taskStore.expireSubmitted({ ttlMs: this.instance.submittedTtlMs });
    return { leases: leases.length, submitted: submitted.length };
  }

  health() {
    return {
      ok: true,
      service: "a2a",
      instanceId: this.instance.id,
      version: String((this.profile && this.profile.meta && this.profile.meta.version) || "0.1.0"),
      // Deliberately no token, Profile body, workspace path or model detail.
      agent: this.instance.agent || null,
      features: ["tasks", "events"],
    };
  }
}

export default { A2A_ERROR, A2AError, A2AConflict, A2AProtocolService, taskToJson };
