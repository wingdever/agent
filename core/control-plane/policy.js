"use strict";

// Command policy table: the declarative half of the management control plane.
// Handlers stay in core/rpc/handlers/*.js; this file says what each command
// means to an actor (read/write, risk, scope, exposure, audit).
//
// The table is intentionally explicit. A new management command without a
// policy fails the strict RPC registry at startup, which is the fail-closed
// behaviour G4 needs.

const KINDS = new Set(["read", "write", "destructive"]);
const RISKS = new Set(["low", "medium", "high"]);
const CONFIRMATIONS = new Set(["none", "explicit", "reauth"]);
const AUDIT_MODES = new Set(["none", "summary", "full"]);

const DEFAULT_EXPOSE = Object.freeze({ ui: true, agent: false, remote: false, service: false });
const DEFAULT_AUDIT = Object.freeze({ mode: "summary", redact: [] });

function domainOf(name) {
  return String(name).split(".")[0];
}

function command(name, overrides = {}) {
  const kind = overrides.kind || "read";
  const auditMode = overrides.audit && overrides.audit.mode
    ? overrides.audit.mode
    : (kind === "read" ? "none" : "summary");
  return {
    name,
    domain: overrides.domain || domainOf(name),
    summary: overrides.summary || name,
    kind,
    risk: overrides.risk || (kind === "destructive" ? "high" : (kind === "write" ? "medium" : "low")),
    scopes: overrides.scopes || ["control.read"],
    confirmation: overrides.confirmation || (kind === "destructive" ? "explicit" : "none"),
    expose: { ...DEFAULT_EXPOSE, ...(overrides.expose || {}) },
    audit: {
      ...DEFAULT_AUDIT,
      mode: auditMode,
      ...(overrides.audit || {}),
    },
  };
}

function read(name, overrides = {}) {
  return command(name, { ...overrides, kind: "read", scopes: overrides.scopes || ["control.read"] });
}

function write(name, overrides = {}) {
  return command(name, {
    ...overrides,
    kind: overrides.kind || "write",
    scopes: overrides.scopes || ["control.write"],
  });
}

function uiOnly(name, overrides = {}) {
  return write(name, {
    ...overrides,
    expose: { ui: true, agent: false, remote: false, ...(overrides.expose || {}) },
  });
}

function agentRead(name, overrides = {}) {
  return read(name, { ...overrides, expose: { ui: true, agent: true, remote: false, ...(overrides.expose || {}) } });
}

function agentWrite(name, overrides = {}) {
  return write(name, { ...overrides, expose: { ui: true, agent: true, remote: false, ...(overrides.expose || {}) } });
}

function serviceOnly(name, overrides = {}) {
  return write(name, {
    ...overrides,
    expose: { ui: false, agent: false, remote: false, service: true, ...(overrides.expose || {}) },
  });
}

export const COMMAND_POLICIES = {
  // ---- agents ----
  "agent.list": agentRead("agent.list", { summary: "列出 main Profile 与可选 Profile" }),
  "agent.get": agentRead("agent.get", { summary: "读取一个 Agent Profile" }),
  "agent.upsert": agentWrite("agent.upsert", {
    summary: "创建或更新 Agent Profile",
    scopes: ["agent.write"],
    confirmation: "explicit",
    audit: { mode: "summary", redact: ["instructions", "prompt"] },
  }),
  "agent.delete": write("agent.delete", {
    summary: "删除一个可选 Agent Profile",
    kind: "destructive",
    scopes: ["agent.write"],
    confirmation: "explicit",
    expose: { ui: true, agent: false, remote: false },
    audit: { mode: "full" },
  }),

  // ---- channels ----
  // read-only consumer view; channel lifecycle lives in channel-service
  "channel.list": agentRead("channel.list", { summary: "列出消费者通道实例" }),
  "channel.serviceInfo": agentRead("channel.serviceInfo", { summary: "读取 channel-service 连接信息" }),
  "channel.reconnect": agentWrite("channel.reconnect", {
    summary: "重新探测并连接一个通道服务",
    scopes: ["channel.write"],
    confirmation: "explicit",
  }),
  "channel.disconnect": agentWrite("channel.disconnect", {
    summary: "断开一个通道服务的连接",
    scopes: ["channel.write"],
    confirmation: "explicit",
  }),
  "channel.setMode": agentWrite("channel.setMode", {
    summary: "切换通道的自动/手动模式",
    scopes: ["channel.write"],
    confirmation: "explicit",
  }),
  // Manual-mode chat (read-only history views + send). subscribe is streaming.
  "channel.conversations": agentRead("channel.conversations", { summary: "列出通道会话" }),
  "channel.history": agentRead("channel.history", { summary: "读取通道会话历史" }),
  "channel.send": agentWrite("channel.send", { summary: "手动发送通道消息", scopes: ["channel.write"] }),
  "channel.subscribe": agentRead("channel.subscribe", { summary: "订阅通道实时消息" }),
  "channel.setAgent": agentWrite("channel.setAgent", {
    summary: "把通道绑定到另一个 Agent Profile",
    scopes: ["channel.write"],
    confirmation: "explicit",
  }),

  // ---- config / providers / permissions ----
  "config.get": agentRead("config.get", { summary: "读取用户设置" }),
  "config.set": agentWrite("config.set", {
    summary: "写入用户设置",
    scopes: ["config.write"],
    confirmation: "explicit",
    audit: { mode: "summary", redact: ["apiKey", "token", "password", "secret"] },
  }),
  "config.providers.get": agentRead("config.providers.get", { summary: "读取 provider 配置" }),
  "config.providers.upsert": write("config.providers.upsert", {
    summary: "写入 provider 配置（含凭证）",
    scopes: ["config.write"],
    confirmation: "explicit",
    expose: { ui: true, agent: false, remote: false },
    audit: { mode: "summary", redact: ["apiKey", "token", "password", "secret", "headers", "authorization"] },
  }),
  "config.permissions.get": agentRead("config.permissions.get", { summary: "读取权限策略" }),
  "config.permissions.upsert": write("config.permissions.upsert", {
    summary: "写入权限策略",
    kind: "destructive",
    scopes: ["permissions.admin"],
    confirmation: "reauth",
    expose: { ui: true, agent: true, remote: false },
    audit: { mode: "full" },
  }),
  "config.permissions.bashPolicy.upsert": write("config.permissions.bashPolicy.upsert", {
    summary: "写入 bash 权限策略",
    kind: "destructive",
    scopes: ["permissions.admin"],
    confirmation: "reauth",
    expose: { ui: true, agent: true, remote: false },
    audit: { mode: "full" },
  }),
  "config.permissions.fsPolicy.upsert": write("config.permissions.fsPolicy.upsert", {
    summary: "写入文件系统权限策略",
    kind: "destructive",
    scopes: ["permissions.admin"],
    confirmation: "reauth",
    expose: { ui: true, agent: true, remote: false },
    audit: { mode: "full" },
  }),

  // ---- catalog / read-only discovery ----
  "models.fetch": agentRead("models.fetch", { domain: "catalog", summary: "从 provider 拉取模型列表" }),
  "models.capabilities": agentRead("models.capabilities", { domain: "catalog", summary: "查询模型能力" }),
  "models.contextWindow": agentRead("models.contextWindow", { domain: "catalog", summary: "查询模型上下文窗口" }),
  "skills.list": agentRead("skills.list", { domain: "catalog", summary: "列出技能" }),
  "skills.get": agentRead("skills.get", { domain: "catalog", summary: "读取技能" }),
  "tools.list": agentRead("tools.list", { domain: "catalog", summary: "列出可用工具" }),
  "loops.get": agentRead("loops.get", { domain: "catalog", summary: "读取循环节点" }),
  "loops.list": agentRead("loops.list", { domain: "catalog", summary: "列出循环节点" }),
  "loops.upsert": write("loops.upsert", {
    domain: "catalog",
    summary: "写入循环 hook（高风险配置）",
    scopes: ["config.write"],
    confirmation: "explicit",
    expose: { ui: true, agent: false, remote: false },
    audit: { mode: "full" },
  }),
  "fs.read": read("fs.read", { domain: "catalog", summary: "读取工作区文件", expose: { ui: true, agent: false, remote: false } }),

  // ---- flows ----
  "flow.nodeTypes": agentRead("flow.nodeTypes", { summary: "列出 Flow 节点类型" }),
  "flow.list": agentRead("flow.list", { summary: "列出 Flow" }),
  "flow.get": agentRead("flow.get", { summary: "读取 Flow" }),
  "flow.save": agentWrite("flow.save", {
    summary: "保存 Flow",
    scopes: ["flow.write"],
    confirmation: "explicit",
  }),
  "flow.validate": agentRead("flow.validate", { summary: "校验 Flow" }),
  "flow.delete": write("flow.delete", {
    summary: "删除 Flow",
    kind: "destructive",
    scopes: ["flow.write"],
    confirmation: "explicit",
    expose: { ui: true, agent: false, remote: false },
    audit: { mode: "full" },
  }),
  "flow.runs": agentRead("flow.runs", { summary: "列出 Flow 运行记录" }),
  "flow.run": agentWrite("flow.run", {
    summary: "运行 Flow",
    scopes: ["flow.write"],
    confirmation: "explicit",
  }),

  // ---- router / sessions / tasks ----
  "router.state": agentRead("router.state", { summary: "读取 Router 当前状态" }),
  "router.bind_session": uiOnly("router.bind_session", {
    summary: "把 Router 绑定到一个会话",
    scopes: ["router.write"],
    confirmation: "explicit",
  }),
  "router.set_holder": uiOnly("router.set_holder", {
    summary: "设置 Router holder",
    kind: "destructive",
    scopes: ["router.write"],
    confirmation: "explicit",
    audit: { mode: "full" },
  }),
  "router.workers": agentRead("router.workers", { summary: "列出 Router worker" }),
  "router.tasks": agentRead("router.tasks", { summary: "列出 Router Task" }),
  "router.subscribe": read("router.subscribe", { summary: "订阅 Router 事件", expose: { ui: true, agent: false, remote: false } }),
  "router.cancel": uiOnly("router.cancel", {
    summary: "取消当前 Router 工作",
    kind: "destructive",
    scopes: ["router.write"],
    confirmation: "explicit",
    audit: { mode: "full" },
  }),
  "router.chat_open": uiOnly("router.chat_open", { summary: "打开 Router 聊天", scopes: ["router.write"], confirmation: "none" }),
  "router.chat_prompt": uiOnly("router.chat_prompt", { summary: "向 Router 聊天发送输入", scopes: ["router.write"], confirmation: "none" }),
  "router.chat_close": uiOnly("router.chat_close", { summary: "关闭 Router 聊天", scopes: ["router.write"], confirmation: "none" }),
  "router.task_continue": agentWrite("router.task_continue", {
    summary: "继续一个 Task",
    scopes: ["router.write"],
    confirmation: "explicit",
  }),
  "router.task_close": write("router.task_close", {
    summary: "结束一个 Task",
    kind: "destructive",
    scopes: ["router.write"],
    confirmation: "explicit",
    expose: { ui: true, agent: false, remote: false },
    audit: { mode: "full" },
  }),
  "router.review": uiOnly("router.review", { summary: "提交 Router 审阅结果", scopes: ["router.write"], confirmation: "none" }),
  "router.task_dispatch": agentWrite("router.task_dispatch", {
    summary: "向 Router 派发 Task",
    scopes: ["router.write"],
    confirmation: "explicit",
  }),
  "router.bridge_start": uiOnly("router.bridge_start", {
    summary: "启动 worker 网桥",
    kind: "destructive",
    scopes: ["router.write"],
    confirmation: "explicit",
    audit: { mode: "full" },
  }),
  "router.bridge_stop": uiOnly("router.bridge_stop", {
    summary: "停止 worker 网桥",
    kind: "destructive",
    scopes: ["router.write"],
    confirmation: "explicit",
    audit: { mode: "full" },
  }),
  "router.instance_create": uiOnly("router.instance_create", {
    summary: "从工作区创建 worker 实例",
    scopes: ["router.write"],
    confirmation: "none",
  }),

  // ---- goals (existing goal tools remain the primary agent surface) ----
  "goal.get": agentRead("goal.get", { summary: "读取目标状态" }),
  "goal.create": uiOnly("goal.create", { summary: "创建目标", scopes: ["goal.write"] }),
  "goal.edit": uiOnly("goal.edit", { summary: "编辑目标", scopes: ["goal.write"] }),
  "goal.pause": uiOnly("goal.pause", { summary: "暂停目标", scopes: ["goal.write"] }),
  "goal.resume": uiOnly("goal.resume", { summary: "恢复目标", scopes: ["goal.write"] }),
  "goal.clear": uiOnly("goal.clear", { summary: "清除目标", scopes: ["goal.write"], kind: "destructive", audit: { mode: "full" } }),

  // ---- interactions: users answer, agents never do ----
  "interactions.approve": uiOnly("interactions.approve", { summary: "回答工具审批", scopes: ["interaction.respond"], confirmation: "none", audit: { mode: "none" } }),
  "interactions.answerQuestions": uiOnly("interactions.answerQuestions", { summary: "回答用户问题", scopes: ["interaction.respond"], confirmation: "none", audit: { mode: "none" } }),
  "interactions.answerPlanReview": uiOnly("interactions.answerPlanReview", { summary: "回答计划审阅", scopes: ["interaction.respond"], confirmation: "none", audit: { mode: "none" } }),
  "interactions.answerUserJob": uiOnly("interactions.answerUserJob", { summary: "回答用户任务", scopes: ["interaction.respond"], confirmation: "none", audit: { mode: "none" } }),
  "plan.get": agentRead("plan.get", { summary: "读取当前计划" }),
  "plan.set": uiOnly("plan.set", { summary: "写入当前计划", scopes: ["interaction.respond"], confirmation: "none", audit: { mode: "none" } }),

  // ---- turn ----
  "turn.state": agentRead("turn.state", { summary: "读取轮次状态" }),
  "turn.pause": uiOnly("turn.pause", { summary: "暂停轮次", kind: "destructive", scopes: ["turn.control"], confirmation: "explicit", audit: { mode: "full" } }),
  "turn.resume": uiOnly("turn.resume", { summary: "恢复轮次", kind: "destructive", scopes: ["turn.control"], confirmation: "explicit", audit: { mode: "full" } }),

  // ---- terminal panel ----
  "terminal.panel.list": read("terminal.panel.list", { summary: "列出终端面板", expose: { ui: true, agent: false, remote: false } }),
  "terminal.panel.open": uiOnly("terminal.panel.open", { summary: "打开终端面板", scopes: ["terminal.manage"], confirmation: "explicit" }),
  "terminal.panel.close": uiOnly("terminal.panel.close", { summary: "关闭终端面板", scopes: ["terminal.manage"], confirmation: "explicit" }),

  // ---- chat: UI/runtime only, never a management agent tool ----
  "chat.send": uiOnly("chat.send", { summary: "发送一轮聊天", scopes: ["chat.use"], confirmation: "none", audit: { mode: "none" } }),
  "chat.stop": uiOnly("chat.stop", { summary: "中断会话当前轮次", scopes: ["chat.use"], confirmation: "none", audit: { mode: "none" } }),
  "chat.compact": uiOnly("chat.compact", { summary: "压缩会话", scopes: ["chat.use"], confirmation: "none", audit: { mode: "none" } }),

  // ---- host service: external protocol adapters (ACP bridge) ----
  // These are not UI commands. They expose only to the `service` actor and
  // carry no interactive confirmation: the bridge is a trusted local adapter,
  // not the owner UI.
  "host.session.create": serviceOnly("host.session.create", {
    summary: "为外部适配器创建 host 会话",
    scopes: ["host.session"],
    confirmation: "none",
    audit: { mode: "none" },
  }),
  "host.session.list": command("host.session.list", {
    summary: "列出 host 会话",
    kind: "read",
    scopes: ["host.session"],
    expose: { ui: false, agent: false, remote: false, service: true },
    audit: { mode: "none" },
  }),
  "host.session.get": command("host.session.get", {
    summary: "读取并校验 host 会话",
    kind: "read",
    scopes: ["host.session"],
    expose: { ui: false, agent: false, remote: false, service: true },
    audit: { mode: "none" },
  }),
  "host.session.close": serviceOnly("host.session.close", {
    summary: "关闭 host 会话并释放 Agent 实例",
    scopes: ["host.session"],
    confirmation: "none",
    audit: { mode: "none" },
  }),
  "host.chat": serviceOnly("host.chat", {
    summary: "向 host 会话发送一轮 prompt",
    scopes: ["host.chat"],
    confirmation: "none",
    audit: { mode: "none" },
  }),
  "host.chat.cancel": serviceOnly("host.chat.cancel", {
    summary: "取消 host 会话当前 turn",
    scopes: ["host.chat"],
    confirmation: "none",
    audit: { mode: "none" },
  }),
  "host.interaction.respond": serviceOnly("host.interaction.respond", {
    summary: "回答 host 会话的审批、问题或计划审阅",
    scopes: ["host.interaction"],
    confirmation: "none",
    audit: { mode: "none" },
  }),

  // ---- storage / session inspection ----
  "workspace.list": agentRead("workspace.list", { summary: "列出工作区" }),
  "workspace.create": uiOnly("workspace.create", { summary: "创建工作区", scopes: ["workspace.write"] }),
  "workspace.delete": uiOnly("workspace.delete", { summary: "删除工作区", kind: "destructive", scopes: ["workspace.write"], confirmation: "explicit", audit: { mode: "full" } }),
  "session.list": agentRead("session.list", { summary: "列出会话" }),
  "session.create": uiOnly("session.create", { summary: "创建会话", scopes: ["session.write"] }),
  "session.discard": uiOnly("session.discard", { summary: "废弃会话尾巴", scopes: ["session.write"] }),
  "session.branch": uiOnly("session.branch", { summary: "从消息处分出会话尾巴", scopes: ["session.write"] }),
  "session.update": uiOnly("session.update", { summary: "更新会话", scopes: ["session.write"] }),
  "session.delete": uiOnly("session.delete", { summary: "删除会话", kind: "destructive", scopes: ["session.write"], confirmation: "explicit", audit: { mode: "full" } }),
  "session.restore": uiOnly("session.restore", { summary: "恢复会话", scopes: ["session.write"] }),
  "session.compactions": agentRead("session.compactions", { summary: "读取会话压缩记录" }),
  "session.trajectory": agentRead("session.trajectory", { summary: "读取会话轨迹" }),
  "session.tail": read("session.tail", { summary: "读取会话尾巴", expose: { ui: true, agent: false, remote: false } }),
  "session.subscribe": read("session.subscribe", { summary: "订阅会话与列表变更事件", expose: { ui: true, agent: false, remote: false } }),
  "turn.list": agentRead("turn.list", { summary: "列出轮次" }),
  "step.list": read("step.list", { summary: "列出步骤", expose: { ui: true, agent: false, remote: false } }),
  "message.list": read("message.list", { summary: "列出消息", expose: { ui: true, agent: false, remote: false } }),
  "call.list": read("call.list", { summary: "列出工具调用", expose: { ui: true, agent: false, remote: false } }),

  // ---- control plane self-description ----
  "control.catalog": read("control.catalog", { summary: "列出当前 actor 可见的管理命令", expose: { ui: true, agent: true, remote: true } }),
  "control.describe": read("control.describe", { summary: "读取一条管理命令的 schema 与风险", expose: { ui: true, agent: true, remote: true } }),
  "control.history": read("control.history", { summary: "读取管理审计记录", expose: { ui: true, agent: true, remote: true } }),
  "control.confirm": uiOnly("control.confirm", { summary: "确认并执行一条待确认命令", scopes: ["control.write"], confirmation: "none", audit: { mode: "none" } }),

  // ---- device-link bridge (UI drives the independent device-link surface) ----
  "device.call": read("device.call", { summary: "转发一条 device-link 命令到设备", expose: { ui: true, agent: false, remote: false } }),
  "device.status": read("device.status", { summary: "读取 USB 设备连接状态", expose: { ui: true, agent: false, remote: false } }),
  "device.connect": uiOnly("device.connect", { summary: "建立 USB 设备链路并握手", scopes: ["device.write"] }),

  // ---- remote access (agent-specs docs/v2/remote/auth.md) ----
  "remote.status": read("remote.status", { summary: "Read remote access state: listener, host key, pairing window, devices", expose: { ui: true, agent: false, remote: false } }),
  "remote.setEnabled": uiOnly("remote.setEnabled", { summary: "Turn remote access on or off", scopes: ["remote.write"] }),
  "remote.pairing.start": uiOnly("remote.pairing.start", { summary: "Open a pairing window and return the QR content", scopes: ["remote.write"] }),
  "remote.pairing.pending": read("remote.pairing.pending", { summary: "List pairing requests waiting for the owner", expose: { ui: true, agent: false, remote: false } }),
  "remote.pairing.answer": uiOnly("remote.pairing.answer", { summary: "Allow or refuse a pairing request", scopes: ["remote.write"] }),
  "remote.devices": read("remote.devices", { summary: "List paired devices", expose: { ui: true, agent: false, remote: false } }),
  "remote.revoke": write("remote.revoke", {
    summary: "Remove a paired device",
    kind: "destructive",
    scopes: ["remote.write"],
    confirmation: "none",
    expose: { ui: true, agent: false, remote: false },
    audit: { mode: "full" },
  }),
  "device.disconnect": uiOnly("device.disconnect", { summary: "断开 USB 设备链路", scopes: ["device.write"] }),
};

export function policyFor(name) {
  const policy = COMMAND_POLICIES[name];
  if (!policy) throw new Error(`no control-plane policy for command "${name}"`);
  validatePolicy(policy);
  return policy;
}

export function validatePolicy(policy) {
  if (!policy || typeof policy.name !== "string" || !policy.name) throw new Error("control policy requires a name");
  if (typeof policy.domain !== "string" || !policy.domain) throw new Error(`control policy "${policy.name}" requires a domain`);
  if (!KINDS.has(policy.kind)) throw new Error(`control policy "${policy.name}" has invalid kind`);
  if (!RISKS.has(policy.risk)) throw new Error(`control policy "${policy.name}" has invalid risk`);
  if (!Array.isArray(policy.scopes) || !policy.scopes.length || policy.scopes.some((scope) => typeof scope !== "string" || !scope)) {
    throw new Error(`control policy "${policy.name}" requires non-empty scopes`);
  }
  if (!CONFIRMATIONS.has(policy.confirmation)) throw new Error(`control policy "${policy.name}" has invalid confirmation`);
  if (!policy.expose || typeof policy.expose !== "object") throw new Error(`control policy "${policy.name}" requires expose`);
  for (const key of ["ui", "agent", "remote", "service"]) {
    if (typeof policy.expose[key] !== "boolean") throw new Error(`control policy "${policy.name}" expose.${key} must be boolean`);
  }
  if (!policy.audit || typeof policy.audit !== "object") throw new Error(`control policy "${policy.name}" requires audit`);
  if (!AUDIT_MODES.has(policy.audit.mode)) throw new Error(`control policy "${policy.name}" has invalid audit.mode`);
  if (policy.audit.redact !== undefined && (!Array.isArray(policy.audit.redact) || policy.audit.redact.some((key) => typeof key !== "string"))) {
    throw new Error(`control policy "${policy.name}" audit.redact must be a string array`);
  }
  return policy;
}

export const POLICY_SETS = Object.freeze({ KINDS, RISKS, CONFIRMATIONS, AUDIT_MODES });
export default { COMMAND_POLICIES, policyFor, validatePolicy, POLICY_SETS };
