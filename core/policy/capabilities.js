"use strict";

// Runtime slots: process-external resources a tool call may reach (proxy/channel).
// These are not tool grants and not tool-pack grouping; see docs/glossary.md.
//
// Tools never import a slot: slots are composed once at startup and handed here as
// values. That is what keeps `tools` a leaf-ish layer (no core internals, no
// channels, no providers) while still giving the model real capability: the tool
// sees "the proxies this run actually has", not the machinery behind them.
//
// Lookup is by instance id, never by position: order in config must not decide
// which human a write lands on.
//
// Channels arrive here as a *manager*, not as instances: a channel has a lifecycle
// the model may drive (start/stop), so the handle must be the thing that owns
// status, not a snapshot of it.

export function createRuntimeSlots({ proxies = [], channels = null } = {}) {
  const byId = new Map();

  for (const proxy of proxies) {
    if (!proxy || typeof proxy !== "object") throw new TypeError("capabilities: proxy must be an object");
    if (!proxy.instanceId) throw new TypeError("capabilities: every proxy needs an instanceId");
    byId.set(String(proxy.instanceId), proxy);
  }

  if (channels) {
    if (typeof channels !== "object") throw new TypeError("capabilities: channels must be an object or null");
    for (const fn of ["list", "status", "start", "stop"]) {
      if (typeof channels[fn] !== "function") {
        throw new TypeError(`capabilities: channels.${fn} must be a function`);
      }
    }
  }

  function list() {
    return [...byId.values()].map((proxy) => ({
      instanceId: proxy.instanceId,
      type: proxy.type,
      scopes: Array.isArray(proxy.scopes) ? [...proxy.scopes] : [],
    }));
  }

  function proxy(id) {
    const key = String(id);
    const found = byId.get(key);
    if (!found) {
      const known = list().map((entry) => entry.instanceId);
      throw new Error(`unknown proxy "${key}" (known: ${known.join(", ") || "none"})`);
    }
    return found;
  }

  return {
    proxy,
    listProxies: list,
    hasProxy: (id) => byId.has(String(id)),
    // Null when the deployment has no channel slot wired in; the tool reports that
    // as "unavailable" rather than inventing a channel.
    channels,
    listChannels: () => (channels ? channels.list() : []),
  };
}

// ---------------------------------------------------------------------------
// Tool grant surface
// ---------------------------------------------------------------------------
//
// Tool grants are separate from runtime slots above. A tool declares tags in
// registry.json and gets only the matching facades here. This is an execution
// authorization boundary, not a tool-pack grouping. Phase 1 defines the first
// tags; tools without `requires` keep the legacy full `exec` until migrated
// (docs/glossary.md, docs/agents/capabilities.md).

const GOAL_METHODS = ["get", "create", "edit", "pause", "resume", "complete", "block"];

function unavailableMethod(tag, method) {
  return () => {
    throw new Error(`grant "${tag}" is unavailable for ${method}()`);
  };
}

function unavailableGrant(tag, methods) {
  const facade = {};
  for (const method of methods) facade[method] = unavailableMethod(tag, method);
  return Object.freeze(facade);
}

// Map exposed method names to a source object's methods. Missing methods fail
// when called, not at assembly time: a missing deployment service should not
// crash the whole tool registry.
function sourceGrant(tag, source, methods) {
  if (!source) return null;
  const facade = {};
  for (const method of methods) {
    const actual = typeof method === "string" ? method : method.actual;
    const exposed = typeof method === "string" ? method : method.exposed;
    const fn = source && source[actual];
    facade[exposed] = typeof fn === "function" ? fn.bind(source) : unavailableMethod(tag, exposed);
  }
  return Object.freeze(facade);
}

function singleGrant(tag, name, fn) {
  if (typeof fn !== "function") return null;
  const facade = {};
  facade[name] = fn;
  return Object.freeze(facade);
}

function goalGrant({ services }) {
  const goals = services.goals;
  if (!goals) return unavailableGrant("goal.manage", GOAL_METHODS);
  const facade = {};
  for (const method of GOAL_METHODS) {
    if (typeof goals[method] !== "function") {
      throw new Error(`goal service is missing method "${method}" for grant "goal.manage"`);
    }
    facade[method] = goals[method].bind(goals);
  }
  return Object.freeze(facade);
}

function planModeGrant({ agent }) {
  return Object.freeze({
    isActive: () => Boolean(agent && typeof agent.planPolicyActive === "function" && agent.planPolicyActive()),
  });
}

// Background jobs span two stores: live agent jobs (services.jobs) and human
// user jobs (userJob.* store ops). The facade keeps that split out of tools.
function backgroundJobGrant({ runtime = {} }) {
  const jobs = runtime.jobs;
  const store = runtime.store;
  const killUserJob = runtime.killUserJob;
  const startJob = runtime.startJob;

  const requireStore = () => {
    if (!store) throw new Error('grant "background.job" is unavailable: no store');
    return store;
  };

  const agent = Object.freeze({
    list: async (sessionId) => (jobs && typeof jobs.list === "function" ? jobs.list(sessionId) : []),
    get: async (jobId) => (jobs && typeof jobs.get === "function" ? jobs.get(jobId) : null),
    kill: async (jobId) => (jobs && typeof jobs.kill === "function" ? jobs.kill(jobId) : null),
    wait: async (jobId, timeoutMs) => {
      if (!jobs || typeof jobs.wait !== "function") throw new Error('grant "background.job" is unavailable for agent.wait()');
      return jobs.wait(jobId, timeoutMs);
    },
  });

  const user = Object.freeze({
    list: async (sessionId) => requireStore().run("userJob.list", { session_id: sessionId }),
    get: async (jobId) => requireStore().run("userJob.get", { job_id: jobId }),
    kill: async (jobId) => {
      if (typeof killUserJob === "function") await killUserJob(jobId);
      await requireStore().run("userJob.kill", { job_id: jobId });
      return null;
    },
  });

  return Object.freeze({
    agent,
    user,
    start: typeof startJob === "function" ? startJob : undefined,
  });
}

function workflowGrant({ runtime = {} }) {
  const engine = runtime.workflowEngine;
  if (!engine || typeof engine.start !== "function") return null;
  return Object.freeze({
    start: engine && typeof engine.start === "function"
      ? engine.start.bind(engine)
      : unavailableMethod("workflow.run", "start"),
    emit: typeof runtime.emit === "function" ? runtime.emit : () => {},
    maxResultChars: runtime.maxResultChars,
  });
}

function slotProxyGrant({ runtime = {} }) {
  const slots = runtime.capabilities;
  if (!slots) return null;
  return Object.freeze({
    proxy: slots && typeof slots.proxy === "function"
      ? slots.proxy.bind(slots)
      : unavailableMethod("slot.proxy", "proxy"),
    listProxies: slots && typeof slots.listProxies === "function" ? slots.listProxies.bind(slots) : () => [],
  });
}

function controlGrant({ services, agent, runtime = {}, tag }) {
  const controlPlane = services.controlPlane;
  if (!controlPlane) return null;
  const actor = controlPlane.actorForAgent({
    kind: agent && agent.kind ? agent.kind : "normal",
    sessionId: runtime.sessionId != null ? runtime.sessionId : (agent && agent.sessionId),
    profileId: agent && agent.profile ? agent.profile.id : null,
  });
  const read = {
    catalog: (options) => controlPlane.catalog(actor, options),
    describe: (name) => controlPlane.describe(actor, name),
    history: (options) => controlPlane.history(actor, options),
  };
  if (tag === "control.read") return Object.freeze(read);
  return Object.freeze({
    ...read,
    invoke: (name, params, options = {}) => controlPlane.invoke(name, params, { ...options, actor }),
    confirm: (confirmationId) => controlPlane.confirm(confirmationId, actor),
  });
}

// Phone UI over device-link (agent-specs docs/v1/device-link/ui-tree.md).
// Only the two UI commands are exposed, never the generic device.call, so a UI
// tool cannot reach the phone's files or provider config. The first call
// connects; the phone's device-link switch is the user's authorization.
function deviceUiGrant({ runtime = {} }) {
  const link = runtime.deviceLink;
  if (!link || typeof link.call !== "function") return null;
  async function ready() {
    if (!link.status().connected) await link.connect();
  }
  return Object.freeze({
    status: () => link.status(),
    tree: async (params = {}) => { await ready(); return link.call("device.ui.tree", params); },
    act: async (params) => { await ready(); return link.call("device.ui.act", params); },
    text: async (params) => { await ready(); return link.call("device.ui.text", params); },
  });
}

// Phone capabilities over device-link (agent-specs docs/v1/device-link/commands.md
// «手机能力»). Only the four device.phone commands are exposed; each is also
// behind its own switch on the phone, which only the phone's user can turn on.
function devicePhoneGrant({ runtime = {} }) {
  const link = runtime.deviceLink;
  if (!link || typeof link.call !== "function") return null;
  async function call(fn, params) {
    if (!link.status().connected) await link.connect();
    return link.call(fn, params);
  }
  return Object.freeze({
    status: () => link.status(),
    notify: (params) => call("device.phone.notify", params),
    setClipboard: (params) => call("device.phone.clipboard.set", params),
    location: () => call("device.phone.location", {}),
    calendar: (params) => call("device.phone.calendar", params),
  });
}

function slotChannelGrant({ runtime = {} }) {
  const channels = runtime.capabilities && runtime.capabilities.channels;
  if (!channels) return null;
  return sourceGrant("slot.channel", channels, ["list", "status", "start", "stop"]);
}

const TOOL_GRANT_ADAPTERS = {
  "goal.manage": goalGrant,
  "plan.mode": planModeGrant,

  "delegation.spawn": ({ runtime = {} }) => singleGrant("delegation.spawn", "spawn", runtime.subagentSpawn),
  "delegation.fork": ({ runtime = {} }) => singleGrant("delegation.fork", "fork", runtime.subagentFork),
  "delegation.send": ({ runtime = {} }) => singleGrant("delegation.send", "send", runtime.sendMessage),
  "delegation.list": ({ runtime = {} }) => singleGrant("delegation.list", "list", runtime.listAgents),
  "delegation.wait": ({ runtime = {} }) => singleGrant("delegation.wait", "wait", runtime.waitAgent),
  "delegation.interrupt": ({ runtime = {} }) => singleGrant("delegation.interrupt", "interrupt", runtime.interruptAgent),

  "workflow.run": workflowGrant,
  "background.job": backgroundJobGrant,
  "terminal.manage": ({ runtime = {} }) => sourceGrant("terminal.manage", runtime.terminals, [
    "open", "list", "read", "readScreen", "panelList", "getInteractive",
    "send", "signal", "closeTerminal", "run",
  ]),
  "team.manage": ({ runtime = {} }) => sourceGrant("team.manage", runtime.team, [
    "createTask", "getTask", "listTasks", "updateTask",
  ]),
  "schedule.manage": ({ runtime = {} }) => sourceGrant("schedule.manage", runtime.schedule, [
    "create", "edit", "list", "view",
  ]),
  "browser.control": ({ runtime = {} }) => sourceGrant("browser.control", runtime.browser, [
    "click", "navigate", "press", "screenshot", "snapshot", "tabs", "type",
  ]),
  "device.ui": deviceUiGrant,
  "device.phone": devicePhoneGrant,
  "lsp.query": ({ runtime = {} }) => sourceGrant("lsp.query", runtime.lsp, ["query"]),
  "a2a.call": ({ runtime = {} }) => sourceGrant("a2a.call", runtime.a2a && runtime.a2a.client, ["call"]),
  "router.dispatch": ({ runtime = {} }) => sourceGrant("router.dispatch", runtime, [
    { exposed: "dispatch", actual: "routerDispatch" },
    { exposed: "continueTask", actual: "routerContinue" },
    { exposed: "closeTask", actual: "routerClose" },
  ]),
  "interaction.approval": ({ runtime = {} }) => singleGrant("interaction.approval", "request", runtime.requestApproval),
  "interaction.question": ({ runtime = {} }) => singleGrant("interaction.question", "ask", runtime.askUserQuestion),
  "interaction.plan": ({ runtime = {} }) => Object.freeze({
    isActive: typeof runtime.isPlanMode === "function" ? runtime.isPlanMode : () => false,
    review: typeof runtime.reviewPlan === "function" ? runtime.reviewPlan : unavailableMethod("interaction.plan", "review"),
  }),
  "interaction.user-job": ({ runtime = {} }) => Object.freeze({
    request: typeof runtime.requestUserJob === "function" ? runtime.requestUserJob : unavailableMethod("interaction.user-job", "request"),
    kill: typeof runtime.killUserJob === "function" ? runtime.killUserJob : unavailableMethod("interaction.user-job", "kill"),
  }),
  "code.run": ({ runtime = {} }) => sourceGrant("code.run", runtime, [
    { exposed: "run", actual: "runCode" },
  ]),
  "slot.proxy": slotProxyGrant,
  "slot.channel": slotChannelGrant,
  "control.read": controlGrant,
  "control.manage": controlGrant,
};

export function toolGrantTags() {
  return Object.keys(TOOL_GRANT_ADAPTERS);
}

// Build the per-call grant subset. Unknown tags fail closed at assembly time:
// a tool must not silently fall back to the legacy full `exec`.
export function createToolGrants({ requires = [], services = {}, agent = null, runtime = {} } = {}) {
  if (!Array.isArray(requires)) throw new TypeError("createToolGrants: requires must be an array");
  const table = {};
  for (const tag of requires) {
    const adapter = TOOL_GRANT_ADAPTERS[tag];
    if (!adapter) throw new Error(`unknown tool grant tag "${tag}"`);
    table[tag] = adapter({ services, agent, runtime, tag });
  }
  return Object.freeze(table);
}

// Legacy names kept for compatibility; new code uses the canonical terms.
export const createCapabilities = createRuntimeSlots;
export const createToolCapabilities = createToolGrants;
export const toolCapabilityTags = toolGrantTags;

const __exports = {
  createRuntimeSlots,
  createToolGrants,
  toolGrantTags,
  createCapabilities,
  createToolCapabilities,
  toolCapabilityTags,
};
export default __exports;
