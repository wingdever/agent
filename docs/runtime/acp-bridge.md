# ACP Bridge

## 范围

ACP Bridge 是编辑器与 host 之间的**协议适配进程**。它把 ACP JSON-RPC（stdio）翻译成 host 的 HTTP/SSE 服务调用，不拥有 core、不打开 `data/store.db`、不创建 Agent 实例。

```text
编辑器 / ACP Client
        │ ACP JSON-RPC over stdio
        ▼
acp-bridge.js
        │ POST /api/call + SSE
        │ X-Agent-Service-Token
        ▼
host（唯一 createCore）
  ├─ /api/call       UI / service
  ├─ /a2a/*          A2A
  └─ /terminal       单独鉴权
```

`acp-server.js` 是兼容入口，行为和 `acp-bridge.js` 相同；它不再调用 `createCore()`。旧进程内适配仍保留在 `core/acp/direct.js`，只供测试和显式嵌入使用。

## 边界

- **bridge 不 import core 服务或组合根。** 它只依赖 `@agentclientprotocol/sdk`、`lib/acp-bridge/host-client.js` 和 `core/acp/index.js`（纯协议适配，不打开 store）。
- **bridge 不打开 store。** 所有会话、轮次、消息和交互状态由 host 的唯一 core 管理。
- **host 不可达即失败。** 启动时先调用 `host.session.list` 探活；失败直接退出，不回退成本地 core。
- **协议层不直接碰业务。** `core/acp/index.js` 只定义 `backend` 接口：`createSession / listSessions / getSession / closeSession / prompt / cancel / respond`。
- **ACP 不新增运行时。** 仍通过 `AgentRuntime.chat` 驱动同一套 session/turn。

## Host 服务 API

`host.*` 是协议中立命令，只暴露给 `service` actor，不开放给 UI 或 Agent。

| 命令 | 参数 | 返回 | scope |
|---|---|---|---|
| `host.session.create` | `cwd`, `title` | `sessionId`, `cwd`, `title`, `updatedAt` | `host.session` |
| `host.session.list` | `cwd` 可选 | `{ sessions: [...] }` | `host.session` |
| `host.session.get` | `sessionId`, `cwd` | 同上 | `host.session` |
| `host.session.close` | `sessionId` | `{ closed }` | `host.session` |
| `host.chat` | `sessionId`, `text`, `model?`, `effort?` | 流式事件 + 最终结果 | `host.chat` |
| `host.chat.cancel` | `sessionId` | `{ cancelled }` | `host.chat` |
| `host.interaction.respond` | `id`, `kind`, `decision?`, `answers?`, `payload?` | `{ answered }` | `host.interaction` |

`host.session.create` 会：

1. 校验 `cwd` 是绝对路径、存在且是目录，并用 `realpath` 归一化；
2. 复用同一路径的 workspace，不存在则创建；
3. 创建 `kind="normal"` 的 session；
4. 写入 main Profile 快照，使首次 turn、重启和后续 resume 读到同一份基线。

`host.chat` 在 session 已经有 turn 在跑时直接拒绝，不把 ACP prompt 排进 `next-turn`。

## Service actor 与认证

HTTP 传输同时支持两类 actor：

| 调用者 | 凭证 | actor |
|---|---|---|
| UI / owner | `Authorization: Bearer` 或 `X-Agent-Token`；未配置 UI token 时仅 loopback | `kind:"ui"`, `scopes:["*"]` |
| ACP bridge | `X-Agent-Service-Token` | `kind:"service"`, `scopes:["host.session","host.chat","host.interaction"]` |

规则：

- host 启动时设置 `AGENT_SERVICE_TOKEN`；bridge 用 `AGENT_SERVICE_TOKEN` 或 `--token` 读取同一值。
- 带了 `X-Agent-Service-Token` 但值不匹配时直接 401，不降级成 UI。
- service actor 只能看见 `expose.service === true` 的命令；`chat.send`、`session.create`、`interactions.*` 仍不对 service 暴露。
- UI token 不能调用 `host.*`，service token 不能调用管理写命令。

## ACP 方法映射

| ACP 方法 | host 调用 | 说明 |
|---|---|---|
| `initialize` | — | 返回文本 prompt 能力与 `list/resume/close` |
| `authenticate` | — | 空实现 |
| `session/new` | `host.session.create` | 拒绝 `additionalDirectories` 与非空 `mcpServers` |
| `session/list` | `host.session.list` | 支持 `cwd` 过滤，不做 cursor 分页 |
| `session/resume` | `host.session.get` | 校验 cwd；已在本 bridge 激活的 session 拒绝重复 resume |
| `session/close` | `host.session.close` | 中断并释放 Agent 实例，不删除历史 |
| `session/prompt` | `host.chat` | 只接受 text block；一个 session 同时只允许一个 active prompt |
| `session/cancel` | `host.chat.cancel` | 中断当前 turn，`session/prompt` 返回 `cancelled` |

## 事件与交互

`host.chat` 的 SSE 事件沿用 core 的 turn 事件名：

| Core 事件 | ACP update / 行为 |
|---|---|
| `token` | `agent_message_chunk` |
| `reasoning` | `agent_thought_chunk` |
| `tool_call` | `tool_call` |
| `tool_result` | `tool_call_update` |
| `approval-request` | `session/requestPermission`，结果回 `host.interaction.respond` |
| `ask-user-question` | 回空选择；ACP 没有标准问题请求 |
| `plan-review` | 自动接受；工具权限仍单独请求 |
| `turn-end` | 只写 `stopReason`，作为 `session/prompt` 的结果返回 |

客户端断开、权限请求失败或返回非 `allow-once` 时一律 deny，保证 turn 不会永久挂起。

## 失败语义

- host 不可达：bridge 启动时 stderr 报错并以非 0 退出，不提供本地 fallback。
- `host.chat` 返回 error 事件：ACP `session/prompt` 返回 internal error，不伪造 `stopReason`。
- 编辑器断开：bridge 对仍 active 的 session 调 `host.chat.cancel`，随后退出。
- `session/close` 失败只 warn，session 仍从 bridge 的本地表移除。
- bridge 重启后内存中的 ACP session 表丢失；编辑器可用 `session/resume` 重新绑定已有 host session。

## 已知边界

- 同一 host session 还没有 session 级“交互所有者”字段。UI 和 ACP 同时驱动同一 session 时，审批按 interaction id 先到先得；bridge 只处理自己 `host.chat` SSE 里的事件。
- `session/list` 仍返回全部 normal session，只做 cwd 过滤。
- 不支持 `session/load`、`session/delete`、`session/fork`、`session/setConfigOption`、MCP mounts。
- 图片、音频、resource 等非 text prompt block 仍拒绝。
- `host.session.close` 释放内存实例，不删除持久 session；历史仍可在 UI 中恢复查看。

## 代码位置

| 文件 | 职责 |
|---|---|
| `acp-bridge.js` | production 入口：解析 `--host/--token`、探活、连接 stdio |
| `acp-server.js` | 兼容入口，委托 `runAcpBridge()` |
| `lib/acp-bridge/host-client.js` | `/api/call` + SSE 客户端，service token |
| `core/acp/index.js` | ACP 协议、事件映射、交互转发 |
| `core/acp/direct.js` | 进程内 backend，仅测试/嵌入 |
| `core/rpc/handlers/host.js` | `host.*` 命令实现 |
| `core/control-plane/policy.js` | `service` 暴露面与 scope |
| `core/transports/http.js` | service token 认证与 actor 注入 |

## 验证

- `test/core/acp/acp.test.js`：协议、权限、非 text block。
- `test/lib/acp-bridge/host-client.test.js`：HTTP/SSE 客户端与 ACP over HostClient。
- `test/core/rpc/host.test.js`：session 创建/列表/读取/关闭、chat、cancel、interaction。
- `test/core/transports/http-auth.test.js`：service token 注入 service actor，错误 token 不降级。
- `test/core/control-plane/control-plane.test.js`：service actor 只能看见 `host.*`。

验收时额外确认：

- `acp-bridge.js` 进程没有 `createStore` / `createCore` 引用。
- 同时启动 host 与 bridge 时，`data/store.db` 只有 host 一个写者。
- host 关闭后 bridge 请求返回明确错误，不创建本地 `data/store.db`。
