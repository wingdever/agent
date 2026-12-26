"use strict";

// Composition root. Services are created here and returned on a flat `core`
// object; there is intentionally no core.chat / core.approve facade.

// --- foundation service imports ---
// New foundation services append here. Order matters: config -> store -> tools
// -> context -> agent. The integration owner ultimately merges this block.
import path from "path";
import config from "./config/index.js";
import { ModelService } from "./model/index.js";
import { ContextService } from "./context/index.js";
import { InteractionService } from "./interactions/index.js";
import { SessionEvents } from "./session-events/index.js";
import { ToolService } from "./tools/index.js";
import { AgentRuntime } from "./agent.js";
import { runTool } from "./tools/executor.js";
import { createRuntimeSlots } from "./policy/index.js";
import { loadTools } from "./tools/registry.js";
import { loadMcpTools } from "./mcp/index.js";
import _mod0 from "./skills/index.js";
const { SkillRegistry,
  FileSystemSkillProvider,
  setSkillsRegistry, } = _mod0;
import { resolveWorkspaceFolder } from "./context/workspace.js";
import { PROJECT_ROOT } from "./../lib/paths/index.js";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __pathDirname } from "node:path";

// --- extension service imports ---
// New optional/edge services append here; they must not change foundation
// construction order. Tool, channel and protocol packages are loaded by their
// registries and do not become imports in this file.
import { SubagentRuntime } from "./subagent-runtime.js";
import { RouterService, RouterRuntime } from "./router/index.js";
import { createWorkflowService } from "./workflow/index.js";
import { JobService } from "./jobs/index.js";
import { TerminalService } from "./../lib/terminals/index.js";
import { LspService } from "./lsp/index.js";
import { TeamService } from "./team/index.js";
import { ScheduleService } from "./schedule/index.js";
import { A2AService } from "./a2a/index.js";
import { BrowserService } from "./browser/index.js";
import { createFlowService } from "./flow/index.js";
import { createSnapshotService } from "./snapshots/index.js";
import { RemoteAccess } from "./remote/index.js";
import { createRpc } from "./rpc/index.js";
import { mountGoal } from "./goal/index.js";
import { Lifecycle } from "./lifecycle.js";
import {
  createDeviceLinkRouter, createProviderHandlers, createDeviceLinkManager, createAdbLinkFactory, createFsHandlers,
} from "./device-link/index.js";
import { readProviders, writeProviders, USER_DIR } from "./config/index.js";

const __dirname = __pathDirname(__fileURLToPath(import.meta.url));


async function createCore(overrides = {}) {
  // Fail fast before opening the store: no enabled provider/model means the
  // app cannot answer anything, so a clear startup error is better than a
  // silent hardcoded fallback.
  config.resolveTarget({
    provider: overrides.provider,
    model: overrides.model,
    baseUrl: overrides.baseUrl,
    apiKey: overrides.apiKey,
    providers: overrides.providers,
  });

  const lifecycle = new Lifecycle({ logger: console });
  const { createStore } = await import("./storage/index.js");
  const store = await createStore();
  lifecycle.add("store", () => store.close());
  // MCP discovery completes before the service exists, so every turn sees the
  // full tool table; a failing server only drops its own tools.
  const mcp = await loadMcpTools({ servers: overrides.mcpServers });
  lifecycle.add("mcp", () => mcp.close());
  // Seed the MCP table with the built-in tools instead of copying MCP tools into
  // a new Map: ToolService keeps a reference to this one Map, so a reconnect
  // can add or drop MCP tools in place and the next turn sees the change.
  const builtins = await loadTools();
  for (const [name, tool] of builtins) {
    if (!mcp.tools.has(name)) mcp.tools.set(name, tool);
  }
  const tools = new ToolService(mcp.tools);
  // The user terminal tools are a projection of the side panel. When the
  // panel cannot be mounted (IPC transport) or is explicitly disabled, remove
  // them from the default model-visible set; their shared prompt section then
  // disappears with them.
  const terminalPanelEnabled = overrides.terminalPanel !== false
    && process.env.AGENT_TERMINAL_PANEL !== "0"
    && (process.env.AGENT_TRANSPORT || "http") !== "ipc";
  if (!terminalPanelEnabled) {
    for (const name of ["user_terminal_list", "user_terminal_read"]) {
      const tool = tools.get(name);
      if (tool) tool.defaultVisible = false;
    }
  }
  // --- foundation composition ---
  const interactions = new InteractionService({ store });
  const sessionEvents = new SessionEvents();
  const model = new ModelService({ config });
  const skills = createSkillsRegistry();

  const context = new ContextService({ config, model, tools, skills, store });
  const agent = new AgentRuntime({ config, model, context, tools, skills, interactions, store });

  // Slots are composed by the entry layer and handed in: core never imports
  // proxies/ or channels/. Tools reach them only through these handles.
  const capabilities = createRuntimeSlots({
    proxies: overrides.proxies || [],
    channels: overrides.channels || null,
  });

  const core = {
    config,
    model,
    context,
    tools,
    skills,
    interactions,
    sessionEvents,
    agent,
    capabilities,
    subagents: null,
    routerService: null,
    router: null,
    workflow: null,
    jobs: null,
    terminals: null,
    terminalPanelEnabled,
    lsp: null,
    team: null,
    schedule: null,
    a2a: null,
    browser: null,
    flow: null,
    store,
    mcp,
    // Mounted goal module (docs/agents/goal.md); it plugs in through the turn
    // lifecycle interfaces and nothing else references it.
    goals: null,
    snapshots: null,
    controlPlane: null,
    rpc: null,
    // device-link is an independent command surface (agent-specs v2). At this
    // stage only the router with injected provider handlers is mounted; the
    // USB link/session is attached when the transport is composed.
    deviceLink: null,
    // Single process shutdown entry. The launcher writes pause snapshots first,
    // then calls dispose; services are cleaned in reverse construction order.
    dispose: null,
  };
  agent.setCore(core);
  // device-link manager owns the optional USB session. Its inbound router is
  // composed from the config source of truth (provider I/O injected); no
  // device-link module imports config internals. Outbound commands cross the
  // USB link to the phone via the session.
  core.deviceLink = createDeviceLinkManager({
    router: createDeviceLinkRouter({
      protocolVersion: "1",
      handlers: {
        ...createProviderHandlers({ readProviders, writeProviders }),
        ...createFsHandlers({ root: PROJECT_ROOT }),
      },
    }),
    protocolVersion: "1",
    linkFactory: createAdbLinkFactory(),
  });
  // An open device-link socket would keep the process alive after dispose.
  lifecycle.add("deviceLink", () => core.deviceLink.disconnect());
  core.dispose = () => lifecycle.dispose();

  // --- extension composition ---
  // Append-only block: each extension is constructed after the foundation
  // service it consumes. Cross-domain order changes belong to the integration
  // owner, not to a feature branch.
  // The goal module mounts itself over the generic turn lifecycle interfaces
  // (docs/agents/lifecycle.md); the composition only hands it the services.
  core.goals = mountGoal(core, { defaultMaxGoalRounds: config.readGoalConfig().defaultMaxGoalRounds });
  agent.setSubagents(() => core.subagents);
  context.setRuntime(agent);
  core.subagents = new SubagentRuntime(core);
  // RouterService is the governance container; it owns the router role and the 1:1
  // agent governance session. Router dispatches work to an external CodeBuddy
  // worker through a separate bridge process; the bridge owns ACP and its
  // loopback report server.
  core.routerService = new RouterService(core);
  core.router = new RouterRuntime(core);
  lifecycle.add("router", () => core.router.dispose());
  // Team reuses the subagent tree as membership; the board is rooted at the
  // tree's root session and is shared by every descendant.
  core.team = new TeamService({
    store,
    subagents: () => core.subagents,
  });
  core.agent.setTeam(core.team);
  // Background jobs settle into a follow-up turn in the owning session, exactly
  // like a subagent settlement. The service is created after the runtime so the
  // resume path can reach every session instance.
  core.jobs = new JobService({
    store,
    getAgent: (sessionId) => core.agent.get(sessionId),
    resume: (ctx) => core.agent.chat(ctx),
  });
  core.agent.setJobs(core.jobs);
  await core.jobs.init();
  lifecycle.add("jobs", () => core.jobs.disposeAll());
  // Persistent shell sessions are per agent session, not per turn. The service
  // owns process lifetime and idle reaping; tools only see it through exec.
  core.terminals = new TerminalService();
  core.agent.setTerminals(core.terminals);
  lifecycle.add("terminals", () => core.terminals.disposeAll());
  // LSP servers are heavyweight, workspace-indexed child processes. The service
  // reads user/lsp.json at construction and starts a server only on first query.
  core.lsp = new LspService({ logger: console });
  core.agent.setLsp(core.lsp);
  lifecycle.add("lsp", () => core.lsp.disposeAll());
  // Workflow runs read limits from user/settings.json's `workflow` block lazily,
  // so a settings edit applies to the next run without a restart.
  core.workflow = createWorkflowService({ config, getSubagents: () => core.subagents });
  lifecycle.add("workflow", () => core.workflow.disposeAll());
  // Browser automation is optional and lazy: Chromium starts on the first tool
  // call, never at core construction. Sessions own isolated contexts.
  core.browser = new BrowserService({ logger: console });
  lifecycle.add("browser", () => core.browser.stop());
  // Flows are user-edited graphs run by the local backend; they never touch an
  // Agent instance (docs/flow/flow.md).
  core.flow = createFlowService({ store, model, config, tools, runTool, capabilities, browser: core.browser, lsp: core.lsp });
  interactions.setRegistry(agent.registry);
  core.rpc = await createRpc(core);
  // Scheduled tasks are Host-level timers, not Jobs: they persist a rule and
  // deliver a user follow-up when due. Created last so a due task's first timer
  // callback cannot fire before workflow/flow/rpc exist.
  core.schedule = new ScheduleService({
    store,
    resume: (ctx) => core.agent.chat(ctx),
  });
  await core.schedule.init();
  lifecycle.add("schedule", () => core.schedule.dispose());
  // Pause snapshots cross the process boundary only at quit and start
  // (docs/runtime/turn-pause.md §4): the launcher writes them before closing
  // the store and restores them right after the core is composed.
  core.snapshots = createSnapshotService({
    store,
    dir: path.resolve(PROJECT_ROOT, "data", "snapshots"),
  });
  // A2A is an edge adapter over the same agent runtime. It owns no timers or
  // background workers; the HTTP server entry starts it explicitly.
  core.a2a = new A2AService({ store, agent: core.agent, interactions, logger: console });
  // Remote access keys and pairing; the listener is started by the entry
  // (launcher) only when settings.remote.enabled is on.
  core.remote = new RemoteAccess({ dir: path.join(USER_DIR, "remote") });
  return core;
}

function createSkillsRegistry() {
  const skillCfg = config.readSettings().skills || {};
  const registry = new SkillRegistry({
    logger: console,
    collectCacheMaxEntries: Number.isInteger(skillCfg.collectCacheMaxEntries)
      ? skillCfg.collectCacheMaxEntries
      : 128,
  });
  registry.registerProvider((control) =>
    new FileSystemSkillProvider(
      {
        includeDefaultRoots: true,
        bundledSkillDir: skillCfg.bundledSkillDir
          ? path.resolve(skillCfg.bundledSkillDir)
          : path.resolve(__dirname, "..", "skills"),
        customSkillDirs: Array.isArray(skillCfg.customSkillDirs) ? skillCfg.customSkillDirs : [],
        watch: skillCfg.watch !== undefined ? !!skillCfg.watch : true,
      },
      { control, warn: (m) => console.warn(m) }
    )
  );
  setSkillsRegistry(registry);
  return registry;
}

function resolveContextWindow(opts) {
  return config.resolveContextWindow(opts);
}

const __exports = { createCore, AgentRuntime, resolveWorkspaceFolder, resolveContextWindow };
export { createCore, AgentRuntime, resolveWorkspaceFolder, resolveContextWindow };
export default __exports;
