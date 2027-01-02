"use strict";

// UI-facing read-only view of the channel services this core consumes.
// Instance config (id/platform.basic/consumer.basic.servicePort) comes from channel-service's
// channels.json; agent bindings come from user/channel-bindings.json; runtime
// connection state comes from core.channelServices.

import fs from "fs";
import path from "path";
import { PROJECT_ROOT } from "./../../../lib/paths/index.js";
import {
  discoverConsumerTargets, discoverHistoryTargets, serviceConfigFile, serviceRepoRoot,
} from "./../../../lib/channel-service/mode.js";
import { bindingOf, readBindings, writeBindings } from "./../../../lib/channel-consumer/bindings.js";
import { normalizeResponseRule } from "./../../channel-gate/index.js";

const anyId = { oneOf: [{ type: "string" }, { type: "number" }] };
const noParams = { type: "object", properties: {}, additionalProperties: false };
const byId = {
  type: "object",
  properties: { id: anyId },
  required: ["id"],
  additionalProperties: false,
};
const setAgentParams = {
  type: "object",
  properties: {
    id: anyId,
    agent: { oneOf: [{ type: "string" }, { type: "null" }] },
  },
  required: ["id", "agent"],
  additionalProperties: false,
};
const setResponseParams = {
  type: "object",
  properties: {
    id: anyId,
    response: { oneOf: [{ type: "object" }, { type: "null" }] },
  },
  required: ["id", "response"],
  additionalProperties: false,
};

// Any instance present in the service config (even a storage-only one) can
// carry consumer-side bindings/response rules; the instance may be enabled for
// HTTP later without losing its configuration.
function knownChannelId(configFile, id) {
  try {
    const parsed = JSON.parse(fs.readFileSync(configFile, "utf8"));
    const rows = Array.isArray(parsed && parsed.channels) ? parsed.channels : [];
    return rows.some((row) => row && String(row.id) === String(id));
  } catch (_) {
    return false;
  }
}

function keepBindingFields(previous, fields) {
  const next = {
    mode: fields.mode !== undefined ? fields.mode : previous.mode,
    agent: fields.agent !== undefined ? fields.agent : previous.agent,
  };
  if (previous.connected === false) next.connected = false;
  if (previous.response) next.response = previous.response;
  return Object.assign(next, fields);
}

export default function defineChannelCommands(
  rpc,
  {
    configFile = serviceConfigFile(),
    bindingsFile = path.join(PROJECT_ROOT, "user", "channel-bindings.json"),
    agentsDir = path.join(PROJECT_ROOT, "agents"),
  } = {}
) {
  // One row per instance discovered from the service config. Connection state
  // comes from the live listener; the agent binding is a config fact from the
  // local bindings file. A configured instance with no live service still
  // shows up so the UI never silently hides it.
  function consumerRows(core) {
    const discovered = discoverConsumerTargets({ configFile });
    const history = discoverHistoryTargets({ configFile });
    const bindings = readBindings(bindingsFile);
    const services = core && core.channelServices instanceof Map ? core.channelServices : new Map();

    const ids = new Set();
    discovered.forEach((target) => ids.add(target.id));
    history.forEach((target) => ids.add(target.id));
    services.forEach((_entry, id) => ids.add(String(id)));

    return [...ids].map((id) => {
      const target = discovered.find((item) => item.id === id);
      const storage = history.find((item) => item.id === id);
      const entry = services.get(id);
      const listener = entry && entry.listener;
      const historyAvailable = Boolean(core && core.channelHistoryManager && core.channelHistoryManager.available(id));
      const binding = bindingOf(id, bindings);
      if (!target && !entry) {
        return {
          instanceId: id,
          type: storage ? storage.type : "channel",
          endpoint: null,
          available: false,
          reason: "storage-only",
          features: [],
          tokenPresent: false,
          messages: "disabled",
          interactions: "disabled",
          mode: "storage",
          agent: null,
          connected: false,
          response: binding.response,
          historyAvailable,
        };
      }
      return {
        instanceId: id,
        type: (target && target.type) || "channel",
        endpoint: (entry && entry.endpoint) || (target && target.endpoint) || null,
        available: entry ? entry.available !== false : false,
        reason: (entry && entry.reason) || null,
        features: (entry && entry.features) || [],
        tokenPresent: Boolean(entry && entry.tokenPresent),
        messages: listener ? listener.state : "unknown",
        interactions: listener && listener.interactionListener
          ? listener.interactionListener.state
          : "disabled",
        mode: binding.mode,
        agent: binding.agent,
        connected: binding.connected,
        response: binding.response,
        historyAvailable,
      };
    });
  }

  rpc.define({
    name: "channel.list",
    params: noParams,
    handler: (core) => consumerRows(core),
  });

  // Read-only info for the channel sidebar header: where the service repo is
  // and how many discovered instances are currently reachable.
  rpc.define({
    name: "channel.serviceInfo",
    params: noParams,
    handler: (core) => {
      const repoPath = serviceRepoRoot();
      const services = core && core.channelServices instanceof Map ? core.channelServices : new Map();
      const instances = consumerRows(core);
      let configFound = false;
      try { configFound = fs.existsSync(configFile); } catch (_) { /* unreadable */ }
      return {
        repoPath,
        configFile,
        configFound,
        instanceCount: instances.length,
        connectedCount: instances.filter((row) => row.available === true).length,
      };
    },
  });

  // Connect (or re-connect) one instance on user request. The launcher only
  // attaches services that were up at startup; this is how a service brought
  // up later, or one the user disconnected, gets attached without restarting.
  rpc.define({
    name: "channel.reconnect",
    params: byId,
    handler: (core, value) => {
      const manager = core && core.channelConnections;
      if (!manager) throw new Error("channel connections are not available");
      return manager.reconnect(String(value.id));
    },
  });

  // User-initiated disconnect: detach the listener and remember the choice.
  rpc.define({
    name: "channel.disconnect",
    params: byId,
    handler: (core, value) => {
      const manager = core && core.channelConnections;
      if (!manager) throw new Error("channel connections are not available");
      return manager.disconnect(String(value.id));
    },
  });

  rpc.define({
    name: "channel.setAgent",
    params: setAgentParams,
    handler: (core, value) => {
      const id = String(value.id);
      const agent = value.agent == null || value.agent === "" ? null : String(value.agent);
      if (agent && !/^[a-z][a-z0-9-]*$/.test(agent)) {
        throw new Error(`invalid agent id "${agent}"`);
      }
      if (agent && !fs.existsSync(path.join(agentsDir, agent, "config.json"))) {
        throw new Error(`unknown agent "${agent}"`);
      }
      // Only bind instances that actually exist in the service config.
      if (!knownChannelId(configFile, id)) throw new Error(`unknown channel "${id}"`);
      const bindings = readBindings(bindingsFile);
      const previous = bindingOf(id, bindings);
      if (agent) bindings[id] = keepBindingFields(previous, { agent });
      else delete bindings[id];
      writeBindings(bindings, bindingsFile);
      return consumerRows(core).find((entry) => entry.instanceId === id) || null;
    },
  });

  // Per-instance response gate: hard checks + optional cheap semantic model
  // that decides whether a pushed message is a question addressed to the bot.
  // `response: null` clears the rule. Stored on the binding so the next
  // message uses it without restarting the listener.
  rpc.define({
    name: "channel.setResponse",
    params: setResponseParams,
    handler: (core, value) => {
      const id = String(value.id);
      if (!knownChannelId(configFile, id)) throw new Error(`unknown channel "${id}"`);
      const rule = normalizeResponseRule(value.response);
      const bindings = readBindings(bindingsFile);
      const previous = bindingOf(id, bindings);
      if (rule) {
        bindings[id] = keepBindingFields(previous, { response: rule });
      } else if (bindings[id] && typeof bindings[id] === "object") {
        const next = { ...bindings[id] };
        delete next.response;
        if (Object.keys(next).length) bindings[id] = next;
        else delete bindings[id];
      }
      writeBindings(bindings, bindingsFile);
      return consumerRows(core).find((entry) => entry.instanceId === id) || null;
    },
  });

  // Switch an instance between agent mode (run turns) and manual mode (show
  // messages in the UI for a human to answer). Keeps the agent binding.
  const setModeParams = {
    type: "object",
    properties: {
      id: anyId,
      mode: { enum: ["agent", "manual"] },
    },
    required: ["id", "mode"],
    additionalProperties: false,
  };
  rpc.define({
    name: "channel.setMode",
    params: setModeParams,
    handler: (core, value) => {
      const id = String(value.id);
      if (!knownChannelId(configFile, id)) throw new Error(`unknown channel "${id}"`);
      const bindings = readBindings(bindingsFile);
      const previous = bindingOf(id, bindings);
      bindings[id] = keepBindingFields(previous, { mode: value.mode });
      writeBindings(bindings, bindingsFile);
      return consumerRows(core).find((entry) => entry.instanceId === id) || null;
    },
  });
}
