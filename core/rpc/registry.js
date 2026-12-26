"use strict";

import { validateSchema } from "./../schema.js";
import { policyFor } from "./../control-plane/index.js";
import { rpcError } from "../../lib/rpc-errors.js";

const EMPTY_PARAMS = { type: "object", properties: {}, additionalProperties: false };
const DEFAULT_EXPOSE = { ui: true, agent: false, remote: false, service: false };
const DEFAULT_AUDIT = { mode: "none", redact: [] };

// UI-facing command registry. In strict mode every command must have a
// control-plane policy; the registry is the RPC adapter over ControlPlane.
// Non-strict mode is kept for unit tests and ad-hoc handler directories.
class RpcRegistry {
  constructor(core, { strict = false } = {}) {
    this.core = core;
    this.strict = strict === true;
    this.commands = new Map();
    this.controlPlane = null;
  }

  define(descriptor) {
    if (!descriptor || typeof descriptor.name !== "string" || !descriptor.name) {
      throw new Error("rpc command requires a name");
    }
    if (typeof descriptor.handler !== "function") {
      throw new Error('rpc command "' + descriptor.name + '" requires a handler');
    }
    if (this.commands.has(descriptor.name)) {
      throw new Error('duplicate rpc command "' + descriptor.name + '"');
    }

    const policy = this.strict ? policyFor(descriptor.name) : null;
    const command = {
      name: descriptor.name,
      params: descriptor.params || EMPTY_PARAMS,
      streaming: descriptor.streaming === true,
      handler: descriptor.handler,
      preview: descriptor.preview || null,
      domain: descriptor.domain || (policy && policy.domain) || descriptor.name.split(".")[0],
      kind: descriptor.kind || (policy && policy.kind) || "read",
      risk: descriptor.risk || (policy && policy.risk) || "low",
      scopes: descriptor.scopes || (policy && policy.scopes) || [],
      confirmation: descriptor.confirmation || (policy && policy.confirmation) || "none",
      expose: descriptor.expose || (policy && policy.expose) || DEFAULT_EXPOSE,
      audit: descriptor.audit || (policy && policy.audit) || DEFAULT_AUDIT,
      summary: descriptor.summary || (policy && policy.summary) || descriptor.name,
    };
    // A command without scopes is only usable by the local owner actor; this
    // keeps the non-strict test path from accidentally becoming public.
    this.commands.set(command.name, command);
    return this;
  }

  get(name) {
    const command = this.commands.get(name);
    if (!command) throw rpcError("unknown_command", "unknown command: " + name);
    return command;
  }

  isStreaming(name) {
    const command = this.commands.get(name);
    return !!(command && command.streaming);
  }

  list() {
    return [...this.commands.values()].map((c) => ({ name: c.name, streaming: c.streaming }));
  }

  async handle(name, params, options = {}) {
    if (this.controlPlane) return this.controlPlane.invoke(name, params, options);
    const command = this.get(name);
    const value = params == null ? {} : params;
    const violations = validateSchema(command.params, value, { noun: "params" });
    if (violations.length > 0) {
      throw rpcError("invalid_params", "invalid params: " + violations.join("; "));
    }
    const { onEvent = () => {}, onCancel = () => {}, actor = null, uiId = null } = options;
    return await command.handler(this.core, value, { onEvent, onCancel, actor, uiId });
  }
}

const __exports = { RpcRegistry, EMPTY_PARAMS };
export { RpcRegistry, EMPTY_PARAMS };
export default __exports;
