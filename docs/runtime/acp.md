# ACP 适配层（Agent Client Protocol）

## 范围

ACP 是 **客户端驱动 Agent** 的标准协议（类似 AI Agent 的 LSP），不是 Agent-to-Agent（A2A）。本项目把它拆成两层：

- `core/acp` 只做协议映射与事件翻译；
- `acp-bridge.js` 负责 stdio ↔ host HTTP/SSE，不拥有 core、store 或 Agent 实例。

Electron 客户端继续走私有 HTTP / IPC RPC；外部 ACP 客户端通过 bridge 驱动同一个 host core。详细接口见 [`acp-bridge.md`](acp-bridge.md)。

不改写 AgentRuntime 主循环，也不把 ACP 变成 Core 的内部传输层。

## 入口

host 先以正常方式启动，并设置 service token：

```bash
AGENT_SERVICE_TOKEN=... node launcher.js
```

编辑器侧启动 bridge：

```bash
node acp-bridge.js --host http://127.0.0.1:18765 --token "$AGENT_SERVICE_TOKEN"
# 或
AGENT_SERVICE_TOKEN=... pnpm acp
```

`acp-server.js` 是兼容入口，内部委托 `acp-bridge.js`。它不再接受 `--provider/--model/--api-key`，也不再创建 core：模型和 Provider 由 host 的 `config.resolveTarget()` 决定。

bridge 启动时先调用 `host.session.list` 探活。host 不可达或 service token 错误会直接退出，不回退成本地 core。

## 方法

| 方法 | 状态 | 说明 |
|---|---|---|
| `initialize` | 支持 | 返回 `PROTOCOL_VERSION`、文本 prompt 能力、`session/list`/`resume`/`close` 能力 |
| `authenticate` | 空实现 | 本项目没有 ACP 侧登录 |
| `session/new` | 支持 | 调 `host.session.create`；拒绝 `additionalDirectories` 和非空 MCP servers |
| `session/list` | 支持 | 调 `host.session.list`；可用 `cwd` 过滤；不做 cursor 分页 |
| `session/resume` | 支持 | 调 `host.session.get`；要求 `cwd` 与 session 所属 workspace 一致；本 bridge 已激活的 session 拒绝重复 resume |
| `session/close` | 支持 | 调 `host.session.close`；中断并释放 Agent 实例，不删除持久会话 |
| `session/prompt` | 支持 | 调 `host.chat`；只接受 text content block；一个 session 同时只能有一个 active prompt |
| `session/cancel` | 支持 | 调 `host.chat.cancel`；`session/prompt` 返回 `stopReason:"cancelled"` |

未声明、也未实现：`session/load`、`session/delete`、`session/fork`、`session/setConfigOption`、MCP mounts、ACP Client（作为 subagent 后端）。

## 事件映射

`host.chat` 的 SSE 事件被转换为 `session/update`：

| Core 事件 | ACP update |
|---|---|
| `token` | `agent_message_chunk` |
| `reasoning` | `agent_thought_chunk` |
| `tool_call` | `tool_call` |
| `tool_result` | `tool_call_update` |
| `approval-request` | `session/requestPermission` |
| `turn-end` | 只写 `stopReason`，作为 `session/prompt` 的结果返回 |

`tool_result` 的文本被包成 ACP `content` block；状态按 `isError` 映射为 `failed` / `completed`。

## 权限桥接

Core 的 `permission === "ask"` 工具会阻塞在 `InteractionService.requestApproval()`，并发出带内部 `id` 的 `approval-request`。bridge 收到后：

1. 向客户端发 `session/requestPermission`，只给 `allow-once` / `reject-once` 两个一次性选项；
2. 根据客户端选择调用 `host.interaction.respond({ kind:"approval" })`；
3. 客户端报错、连接关闭、或返回 `cancelled` 时一律 deny，保证 turn 不会永久挂起。

`autonomous` 会话会在 Core 内自动 deny，不适合作为 ACP 的权限策略；ACP 会话按普通交互处理。

## 进程内 backend

`createAcpServer({ core })` 仍保留，内部包装成 `core/acp/direct.js`。它直接调用 `core.store` / `core.agent` / `core.interactions`，只用于测试和显式嵌入；production 入口不要使用它。

## 已知边界

- ACP 没有标准的 `ask_user_question` / `plan_review` 请求。当前适配器对用户问题返回空选择，对 plan review 自动接受；工具权限仍单独走 `session/requestPermission`。
- ACP session id 直接复用 host 内部数字 session id 的字符串形式；`session/resume` 依赖它，因此不是随机 UUID。
- `session/list` 当前返回全部 normal 会话，只做 `cwd` 过滤，不实现分页。
- 首版不做 MCP server mounts，`session/new` 收到非空 `mcpServers` 会返回 `invalidParams`。
- `session/prompt` 的 context 只取文本；图片、音频、resource 等 block 目前拒绝。
- 同一 host session 没有 session 级交互所有者字段；UI 与 ACP 同时驱动同一 session 时，审批按 interaction id 先到先得。
- `host.session.close` 只释放内存实例，不删除持久 session。
