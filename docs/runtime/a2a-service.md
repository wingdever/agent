# A2A Service

> 已实现形态：A2A 采用与 QQ Channel 同构的「协议服务 + Agent Profile」拆分。
> **A2A service 是渠道，不是第二个 core。** 它只拥有 A2A HTTP、AgentCard、Task 状态、锁和 token；Agent 行为、session、turn、工具审批仍由 host 里唯一的 core 负责。
>
> **策略归属：工具、权限、autonomy、loops、AgentCard 元数据属于 Agent Profile；Profile 的 `workspace` 只是默认值。实际 workspace 是实例化参数，由创建实例的一方传入或回退到 Profile 默认 / 项目根目录。A2A 服务只负责协议和传输，不重复定义 `approvalPolicy`，也不强制某个 autonomy。**
>
> 本文描述已落地的生产形态。`services/a2a-run/cli.js` + `lib/a2a-service/*` 是 service 进程；`core/a2a/listen.js` 是 core 消费者；`a2a-server.js` 只做兼容入口；旧 standalone 实现移到 `core/a2a/direct.js`，仅测试/显式嵌入使用。`docs/runtime/a2a.md` 保留为协议映射和 legacy direct 说明。

## 1 范围与结论

A2A 是有状态的请求-响应协议，不能只做成一个无状态 HTTP 转发器。它需要长期保存 Task/Context/Message，空闲时能响应 `GetTask`、`CancelTask`、AgentCard，turn 进行中还要能被取消。

因此采用两层：

| 层 | 职责 | 不负责 |
|---|---|---|
| **A2A service**（`services/a2a-run/cli.js`） | A2A HTTP、JSON-RPC、AgentCard、`A2A_TOKEN`、Task/Message 持久化、实例锁、SSE 任务流、claim/lease/result 回传 | 不加载 core，不创建 Agent，不跑 `chat()` |
| **A2A listener**（core 内 `a2a-listen`） | 订阅 Task、解析 Profile、绑定 context→session、调用 `agent.chat`、回传结果/取消 | 不监听公网 A2A 端口，不写 A2A Task 库 |

这和 QQ 的拆分一致：channel 服务负责平台连接和消息库，core 负责 bot 行为；A2A 服务负责协议边缘和 Task 库，core 负责 Agent 行为。

**不采用** `host.a2a.*` 命令式 bridge。那条路线仍然让 host 拥有 Task 状态，并且需要把拥有 `host.session/chat/interaction` 全部权限的 service token 暴露给 A2A 边缘。本设计让 A2A 服务自己拥有协议状态，core 只做消费者。

### 1.1 A2A 开发准则

1. **`a2a.json` 只放实例绑定、协议/传输和实例运行参数。** 实例 id、enabled、`agent` 绑定、端口、token、超时、租约可以在这里；可选的 `workspace` 是实例级覆盖，不是 Agent 配置。`tools`、`permissions`、`autonomy`、`name`、`description`、`skills` 不放。
2. **Agent 本身的配置全部放 Agent Profile。** 包括 identity、persona、instructions、model、tools、权限、autonomy、`loops.json`、AgentCard 元数据。Profile 的 `workspace` 是默认 workspace，不是实例绑定。
3. **不在 A2A 层复制 Profile 策略。** 不新增 `approvalPolicy`，不硬编码 `autonomous`，不额外维护一套工具白名单。
4. **A2A service 只读 Profile 的 AgentCard 元数据。** 它可以用 `loadAgentProfile(id)` 读取 `name` / `description` / `version` / `skills` 来生成 AgentCard，但不创建 Agent、不跑 `chat()`。
5. **A2A 只保留协议能力校验。** 例如 Profile 显式 `supervised` 但没有交互回传通道时拒绝实例；这是防止 turn 挂起，不是替 Profile 决定权限。
6. **Profile 没有的字段先补 Profile schema，不往 `a2a.json` 回填。** `meta.version`、`meta.skills`、`permissions.tools` 都属于这类扩展。`workspace` 是例外：Profile 只提供默认值，实例可以在 `a2a.json` 里覆盖。

## 2 与 QQ Channel 的对应

| QQBot | A2A |
|---|---|
| `services/channel-run/cli.js` / channel service | `services/a2a-run/cli.js` / A2A service |
| channel-service 仓库根的 `channels.json` 实例配置 | `user/a2a.json` 实例配置 |
| `user/channel-bindings.json` 的 agent 绑定 | `a2a.json` 的 `agent` 绑定 |
| 平台连接、token、消息库 | A2A HTTP、`A2A_TOKEN`、Task 库 |
| `channel-listen` 拉消息后跑 turn | `a2a-listen` 拉 Task 后跑 turn |
| `channel-send` / `/proactive` 回复平台 | `/tasks/:id/result` 回传 A2A 服务 |
| Agent Profile 管人格、模型、工具、`loops.json` | 同一套 Agent Profile |

关键相同点：**服务不 import core，core 主动拉取**。  
关键不同点：QQ 入站是异步消息，A2A 的 `SendMessage` 默认要返回 Task；A2A 还有 `CancelTask`、Task 租约和 core 离线时的排队语义。

## 3 拓扑

```text
A2A Client
   │ HTTP JSON-RPC，Authorization: Bearer <A2A_TOKEN>
   ▼
services/a2a-run/cli.js（A2A service，唯一写 Task DB）
   ├─ AgentCard 只读 Profile 的 name/description/version/skills
   ├─ GET  /a2a/:instanceId/agent-card.json
   ├─ POST /a2a/:instanceId
   ├─ GET  /a2a/:instanceId/tasks/subscribe        （SSE，内部 token）
   ├─ POST /a2a/:instanceId/tasks/:taskId/claim    （内部 token）
   ├─ POST /a2a/:instanceId/tasks/:taskId/heartbeat
   ├─ POST /a2a/:instanceId/tasks/:taskId/result
   └─ GET  /a2a/:instanceId/health

        ▲ SSE / claim / heartbeat / result
        │ X-A2A-Service-Token
        │
core（host 内唯一 createCore）
   └─ a2a-listen
        ├─ 读 user/a2a.json，按 instance.agent 加载 Profile
        ├─ contextId → sessionId 绑定（core store）
        ├─ agent.chat({ profile, loops: profile.loops, ...chatOptions(profile) })
        └─ 将结果/取消写回 A2A service
```

A2A service 可以独立重启、独立部署、独立数据库；core 离线时它仍能提供 AgentCard、`GetTask`、`ListTasks`、`CancelTask`，并把新 Task 留在 `SUBMITTED`。

## 4 配置

### 4.1 `user/a2a.json`

原则：**`a2a.json` 描述一个 A2A 实例：绑定哪个 Profile、协议/传输参数、实例级运行参数。** Agent 策略仍放 Profile。所以 `tools`、`permissions`、`autonomy`、`name`、`description`、`skills` 不出现；`workspace` 可以作为实例级覆盖出现。

```jsonc
{
  "instances": [
    {
      "id": "coder",
      "enabled": true,

      // 绑定一个普通 Agent Profile；客户端不能覆盖
      "agent": "a2a-coder",

      // 可选：实例级 workspace 覆盖。省略时用 Profile 默认，再缺省项目根目录
      "workspace": "/path/to/project",

      "host": "127.0.0.1",
      "port": 8787,
      "baseUrl": "http://127.0.0.1:8787",

      // 公网边缘 token；只从环境变量读，不写进 Profile
      "tokenEnv": "A2A_TOKEN_CODER",

      // SendMessage 同步等待上限；超时返回当前 Task，不丢任务
      "requestTimeoutMs": 300000,

      // core claim 后的租约；core 崩溃后过期即失败，不自动重试
      "leaseTtlMs": 60000,

      // 可选：长期无人消费的 SUBMITTED 任务过期时间
      "submittedTtlMs": 86400000
    }
  ]
}
```

规则：

- `agent` 必须是合法 Profile id；缺失或非法时 service 仍能启动，但 core 不接该实例，任务保持 `SUBMITTED`，并记录错误。
- `workspace` 是实例参数，不是 Agent 策略；`a2a.json` 可以显式覆盖 Profile 的默认 workspace。effective workspace = `instance.workspace` → `profile.workspace` → `PROJECT_ROOT`；显式路径非法时拒绝该实例，不静默回退。
- `name`、`description`、`version`、`skills` 不在 `a2a.json`；AgentCard 从 Profile 的 `meta` 派生。缺省值直接为空：`meta.version` 为空串，`meta.skills` 为空数组；不生成 `chat` 占位 skill。
- `tokenEnv` 为空时，A2A JSON-RPC 不启用 Bearer；只建议 loopback 开发使用。
- 服务间 token 默认共享 `data/a2a/service-token`，可用 `A2A_SERVICE_TOKEN` 覆盖。它与 `AGENT_SERVICE_TOKEN` 是两套凭证，不能复用。
- `a2a.json` 不再有 `approvalPolicy`、`tools`、`autonomy` 这类 Agent 策略字段；这些只在 Profile。

### 4.2 Agent Profile

A2A 使用普通 Agent Profile，不新增“A2A 专用 Profile 类型”：

```text
agents/a2a-coder/
  config.json       # identity / model / workspace / tools / permissions / AgentCard meta
  instructions.md
  loops.json        # 该 Profile 的轮内 hooks
```

```jsonc
// agents/a2a-coder/config.json
{
  "identity": "You are a coding agent exposed over A2A.",
  "workspace": "/path/to/project",
  "tools": ["bash", "str_replace_editor", "read"],
  "toolsMode": "selected",
  "permissions": {
    "autonomy": "autonomous",
    "tools": {
      "bash": "ask",
      "str_replace_editor": "allow",
      "read": "allow"
    }
  },
  "meta": {
    "name": "Coder",
    "description": "A2A coding agent",
    "version": "0.1.0",
    "skills": [
      { "id": "code", "name": "Code", "description": "General coding task" }
    ]
  }
}
```

- `a2a.json` 的 `agent` 绑定 Profile；`a2a-listen` 用 `loadAgentProfile(id)` 解析。
- `workspace` 是 Profile 的默认值；`a2a-listen` 用 effective workspace 创建/复用 workspace 和 session，并把结果写入 session 的 workspace，而不是每轮再读 Profile。
- 同一个 Profile 可以被多个实例复用，每个实例通过 `a2a.json` 的 `workspace` 覆盖默认值；Profile 默认值缺省时落到项目根目录。
- `name` / `description` / `version` / `skills` 属于 Profile 的 `meta`；AgentCard 由它们和实例 token 配置合成。
- `tools.mode` / `tools.names` 由 Profile 决定；A2A 不额外改写工具集，也不在 A2A 层拒绝 `all`。
- `permissions.autonomy` 由 Profile 决定。Profile 为 `default` 时，A2A 作为入口把默认解释为 `autonomous`；显式 `autonomous` / `supervised` 优先。
- 如果 Profile 显式 `supervised`，A2A 必须存在可用的交互回传通道。MVP 没有这条通道，因此启动校验会拒绝该实例；不能偷偷改成 `autonomous`，也不能让 turn 挂起。
- Profile 的 `loops.json` 原样传给 `agent.chat`，控制该 Profile 的轮内流程；A2A 服务不解析 `loops.json`。
- 不增加 `builtin.a2a-*` 节点。A2A 端点、Task 表、AgentCard 都不是一轮内的阶段，不能塞进 loop 主干。

Profile schema 已补齐默认 `workspace`、`meta.version`、`meta.skills`、`permissions.tools`，并进入 `profileSnapshot()` 与会话恢复基线；A2A 不再从 Profile 原始 `config` 读这些字段。实际 workspace 仍由实例参数覆盖。

### 4.3 工具权限的现状

需要区分两件事：

- **工具可见性**：`agents/<id>/config.json` 的 `tools.mode` / `tools.names`，属于 Profile，A2A 直接使用。
- **工具单次权限**：`user/permissions.json` 的 `default` 和 `tools[]` 仍是部署级基线；Profile 的 `permissions.tools`（对象 map 或同名数组形式）覆盖同名工具，未列出的工具回落到全局 `default`。

`permissions.tools` 已进入 Profile snapshot，并在 `turn-start` 合并进 `ctx.request.permissions`。A2A 只负责按 Profile 创建 session；工具 ACL 是该 Profile 的一部分，不在 A2A 层复制。

### 4.4 Profile 快照

`a2a-listen` 在首次为某个 `contextId` 创建 session 时：

1. `loadAgentProfile(instance.agent)`；
2. 计算 effective workspace：`instance.workspace` → `profile.workspace` → `PROJECT_ROOT`；路径必须存在且是目录，显式非法直接拒绝；
3. 解析 effective autonomy；若为 `supervised` 且实例没有交互通道，直接拒绝；
4. `persistSessionProfile(store, sessionId, profile, { source: "a2a" })`；
5. 快照失败则 Task `FAILED`，**不回退 main Profile**。

已有 context 的 session 已有快照，后续 turn 以快照为准：Profile 文件修改不会改变已建立 context 的人格/工具；新 context 使用新快照。

## 5 启动与恢复

### 5.1 启动顺序

1. 启动 `services/a2a-run/cli.js --instance=coder`：拿实例锁、打开 Task DB、加载 `a2a.json`、启动 HTTP。
2. 启动 host / launcher：core 创建后，`a2a-listen` 对每个 enabled 实例探活 `/health`，连 `/tasks/subscribe`。
3. core 订阅后先 replay 未消费事件，再持续消费；service 先启动或 core 先启动都可以。

A2A service 不要求 `host.js` 存在；`launcher.js` 里的 core 就可以 attach listener。未来有 headless `host.js` 时也只是换宿主，不改变契约。

### 5.2 重启恢复

| 场景 | 行为 |
|---|---|
| service 重启，Task 为 `SUBMITTED` | 保留并 replay，core 重连后 claim |
| service 重启，Task 为 `WORKING` 且 lease 未过期 | 保留；core 继续 heartbeat/result |
| service 重启，Task 为 `WORKING` 且 lease 已过期 | 标记 `FAILED`，错误 `CORE_LEASE_EXPIRED`；不自动重试 |
| core 重启，旧 Task 为 `WORKING` | 旧 lease 过期后 service 标记 `FAILED`；不自动重试 |
| core 离线，新 `SendMessage` | 任务入库为 `SUBMITTED`；`GetTask` 可用；同步请求超时后返回当前 Task |
| 客户端重试同一 `messageId` | 返回原 Task，不创建第二个 turn |

不自动重试是硬边界：工具可能已经产生副作用，自动重跑会重复执行。需要重试时由客户端用新 `messageId` 发起新 Task。

## 6 公共 A2A API

一个实例挂载在：

```text
GET  /a2a/:instanceId/agent-card.json
GET  /.well-known/agent-card.json
POST /a2a/:instanceId
```

支持方法：

| 方法 | 行为 |
|---|---|
| `SendMessage` | 创建或续接 Task；`configuration.returnImmediately` 可选 |
| `GetTask` | 只读 Task DB，core 离线也可用 |
| `CancelTask` | CAS 标 `CANCELED`，并发布取消事件 |
| `ListTasks` | 按 `contextId` / `state` 过滤，只读 Task DB |
| `GetExtendedAgentCard` | 返回同一份 AgentCard |

不支持：`SendStreamingMessage`、`SubscribeToTask`、push notifications。AgentCard 广告 `streaming:false`。

### 6.1 `SendMessage` 语义

```jsonc
{
  "message": {
    "messageId": "client-retry-key",
    "role": "ROLE_USER",
    "contextId": "ctx-...",
    "parts": [{ "text": "..." }]
  },
  "configuration": { "returnImmediately": true }
}
```

- `messageId` 是幂等键，Task 创建和 message 入库在同一 SQLite 事务里完成。
- `message.parts` 只接受 text；`raw`/`url`/`data` 明确 `-32602`，不静默丢弃。
- 新 `messageId` + 已有 context：若该 context 有非终态 Task，返回 `-32003`；MVP 一个 context 同时只允许一个 active Task。
- `message.taskId` 续接：只允许非终态、且当前没有 active turn 的 Task；终态 Task 返回 `-32004`。
- `returnImmediately:true`：返回当前 Task，通常是 `SUBMITTED`；core 可能稍后 claim 成 `WORKING`。
- 默认同步：等待 `requestTimeoutMs`。超时**不是 JSON-RPC error**，返回当前 Task（`SUBMITTED` 或 `WORKING`），客户端用 `GetTask` 继续轮询。
- core 不在线时，同步请求同样等到超时后返回 `SUBMITTED`，任务不会丢。

### 6.2 错误码

沿用现有 A2A 错误：

| code | 含义 |
|---|---|
| `-32001` | Task 不存在 |
| `-32002` | Task 不可取消 |
| `-32003` | context 已有 active Task |
| `-32004` | Task 不可续接 |
| `-32601` | 方法不支持 |
| `-32602` | 参数/Part 非法 |
| HTTP 401 | Bearer 缺失或错误，不是 Task 状态 |

## 7 内部 Service API

内部端点只给 core 的 `a2a-listen` 使用，要求 `X-A2A-Service-Token`。公网 `A2A_TOKEN` 不能访问内部端点。

| 端点 | 作用 |
|---|---|
| `GET /a2a/:instanceId/tasks/subscribe?since=<seq>` | SSE 任务流；先 replay `seq` 之后的事件，再推新事件 |
| `POST /a2a/:instanceId/tasks/:taskId/claim` | `SUBMITTED → WORKING` CAS；返回 `leaseToken` |
| `POST /a2a/:instanceId/tasks/:taskId/heartbeat` | 续租；`leaseToken` 不匹配返回 409 |
| `POST /a2a/:instanceId/tasks/:taskId/result` | 回传 `COMPLETED` / `FAILED`，必须带 `leaseToken` |
| `GET /a2a/:instanceId/health` | `{ ok, instanceId, version }`，不返回 token 或 Profile 内容 |

SSE 事件格式：

```jsonc
{
  "seq": 42,
  "type": "task.submitted" | "task.working" | "task.canceled" | "task.result",
  "task": { "id": "...", "contextId": "...", "status": { "state": "..." } }
}
```

`claim` 请求：

```jsonc
{
  "consumerId": "core-<pid>-<uuid>",
  "leaseTtlMs": 60000
}
```

`claim` 成功返回 `{ task, leaseToken }`；失败返回 409，core 不能执行该 Task。

`result` 请求：

```jsonc
{
  "leaseToken": "...",
  "state": "TASK_STATE_COMPLETED",
  "artifacts": [{ "parts": [{ "text": "..." }] }],
  "error": null
}
```

service 用 `leaseToken` + `revision` 做 CAS；Task 已被 `CancelTask` 标为 `CANCELED` 时，迟到的 result 被忽略，不能覆盖取消状态。

## 8 Task 状态机

| 触发 | 状态 | 写入方 |
|---|---|---|
| `SendMessage` 创建 Task | `SUBMITTED` | service |
| core `claim` 成功 | `WORKING` | service |
| core 回传成功 | `COMPLETED` + artifacts | service |
| core 回传失败 | `FAILED` + error | service |
| `CancelTask` | `CANCELED` | service |
| lease 过期 | `FAILED` + `CORE_LEASE_EXPIRED` | service |
| 配置/策略拒绝 | `REJECTED`（保留） | service |

- `INPUT_REQUIRED`、`AUTH_REQUIRED` 在 MVP 不使用。
- `ask` 行为由 Profile 的 `permissions.autonomy` 决定：`autonomous` 下 `ask_user_question` 返回空答案、工具审批自动 deny、`request_user_job` 自动取消；`supervised` 会等待交互，MVP 没有交互通道，因此该实例在启动校验阶段被拒绝。
- 工具单次权限由 `user/permissions.json` 与 Profile 的 `permissions.tools` 合成，不再有 A2A 层的 `approvalPolicy`。绝不把工具审批映射成 `AUTH_REQUIRED`。
- `plan-review`：MVP 没有远端审批人，自动拒绝；未来若要支持，必须和 `supervised` 的交互通道一起实现。
- `CancelTask` 是 CAS；turn 稍后成功也不能把 `CANCELED` 改回 `COMPLETED`。

## 9 存储

### 9.1 A2A service 库：`data/a2a/history-<instanceId>.db`

service 是唯一写者，SQLite WAL：

```sql
a2a_tasks (
  task_id, instance_id, context_id, skill, state,
  input, artifacts, error, revision, last_message_id,
  lease_owner, lease_token, lease_expires_at,
  created_at, updated_at, finished_at
)

a2a_messages (
  message_id UNIQUE, task_id, role, parts, created_at
)

a2a_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  type, task_id, payload, created_at
)
```

- **没有 `session_id` 外键**；session 属于 core，不属于 service。
- **没有到 core `workspaces` 的外键**；workspace 是实例创建参数，最终由 core 写入 session，service 不保存。
- `message_id` 唯一约束就是幂等边界；Task + Message 必须同一事务。
- `a2a_events` 用于 SSE replay；service 重启后从 `since` 继续。

### 9.2 core 库

core 只保留 context→session 绑定：

```sql
a2a_contexts (
  context_id UNIQUE, instance_id, session_id, created_at, updated_at
)
```

Task、Message、Artifact 不再写 core `data/store.db`。现有 `a2a_instances` / `a2a_tasks` / `a2a_messages` 是 legacy direct 路径的表，service 模式**不读不写**，也不双写；旧 Task 历史直接丢弃，不迁移、不导入。

## 10 安全边界

- 公网边缘只认 `A2A_TOKEN`；AgentCard 公开，JSON-RPC 在配置 token 时要求 Bearer。
- 内部端点只认 `X-A2A-Service-Token`；与 `AGENT_SERVICE_TOKEN` 完全分离，不把 host 管理权限带到 A2A 边缘。
- `data/a2a/service-token` 由 `services/a2a-run/cli.js` 自动创建，0600；`A2A_SERVICE_TOKEN` 可覆盖。
- 默认 bind `127.0.0.1`；公网部署由反向代理终止 TLS。
- A2A 不强制 autonomy；由 Profile 的 `permissions.autonomy` 决定，`default` 在 A2A 入口解释为 `autonomous`。
- `autonomous` 只表示“不向人提问、ask 自动 deny”，不是 full-access；工具能力仍由 Profile 的 `tools` 和实际工具权限限制。
- `tools.mode:"all"` 不在 A2A 层拒绝；它是否可用由 Profile 显式配置和实例暴露策略决定。公网实例建议 `selected` / `none`，但这是部署建议，不是协议硬编码。
- `supervised` 需要交互通道；MVP 没有，启动校验拒绝，避免无人值守时挂起。
- 客户端不能传 `profileId`、`agent`、`workspace`、`tokenEnv`；`agent` / `tokenEnv` 只从服务端 `a2a.json` 读取，`workspace` 只从服务端实例配置或 Profile 默认值解析。
- 请求体上限 1 MB；rate limit、审计日志和 SSRF allowlist 作为后续项。

## 11 失败语义

| 失败 | 结果 |
|---|---|
| A2A service 不可达 | 客户端连接错误；core 重试订阅；已有 Task 保留在 service DB |
| core 不可达 | 新 Task 留 `SUBMITTED`；`GetTask`/`CancelTask` 仍可用；同步请求超时返回当前 Task |
| core 崩溃 mid-turn | lease 过期后 `FAILED`；不自动重跑 |
| service 崩溃 mid-request | 客户端断开；重启后按 `messageId` 幂等返回原 Task |
| Profile 不存在/非法 | Task `FAILED`；不回退 main |
| Profile 快照写失败 | Task `FAILED`；不回退 main |
| 工具审批被拒 | 工具返回 denied；turn 继续或按模型决定失败 |
| 客户端重复 `messageId` | 返回原 Task |
| Task 已 `CANCELED` 后 result 到达 | 忽略 result，保持 `CANCELED` |
| `SendMessage` 超时 | 返回当前 Task，不是 error；客户端继续 `GetTask` |

## 12 与 ACP Bridge 的区别

| | ACP Bridge | A2A Service |
|---|---|---|
| 生命周期 | 编辑器会话，短连接 | 长期协议端点，随 host 常驻 |
| 状态归属 | host core | A2A service 的 Task DB |
| core 离线 | 请求失败 | `GetTask` 可用，新 Task 排队 |
| 认证 | `AGENT_SERVICE_TOKEN`，host service actor | 公网 `A2A_TOKEN` + 内部 `X-A2A-Service-Token` |
| 请求模式 | `prompt` 同步/流式 | `SendMessage` 可同步等待或 `returnImmediately` |
| 取消 | `host.chat.cancel` | `CancelTask` + SSE 取消事件 + core interrupt |

ACP 继续使用 bridge；A2A 不复用 ACP 的 host 命令。两者相同的是“边缘进程不拥有 core”，不同的是 A2A 自己拥有协议 Task 状态。

## 13 代码位置

实现按以下边界落地：

| 文件 | 职责 |
|---|---|
| `services/a2a-run/cli.js` | production CLI：加载 `a2a.json`、启动 service、处理信号 |
| `a2a-server.js` | 兼容入口，只委托 `runA2AService()`，不创建 core |
| `lib/a2a-service/runtime.js` | 实例锁、service token、SQLite、SSE、生命周期 |
| `lib/a2a-service/config.js` | 读取/校验 `user/a2a.json` |
| `lib/a2a-service/protocol.js` | AgentCard、JSON-RPC、Task 状态机（service 侧） |
| `lib/a2a-service/task-store.js` | `a2a_tasks` / `a2a_messages` / `a2a_events` 的 SQLite 仓库 |
| `lib/a2a-service/http.js` | 公共 A2A 端点 + 内部 claim/result 端点 |
| `core/a2a/listen.js` | core 消费者：订阅、claim、heartbeat、跑 turn、回传 |
| `core/a2a/binder.js` | `contextId → sessionId` 持久绑定 |
| `core/a2a/profile.js` | Profile 解析、workspace 校验、effective autonomy 校验、快照 fail-closed |
| `core/a2a/direct.js` | 旧 standalone/direct 实现；只保留给测试和显式嵌入 |

旧 `core/a2a/http.js` 与 `A2AService` 保留在 direct 路径；service 不再把 `agent.chat` 放在 service 进程里。

## 14 MVP 边界

本版只做：

- 一个 A2A service 实例绑定一个 Agent Profile；
- text only，非流式；
- `SendMessage` 同步等待 + `returnImmediately`；
- `GetTask` / `CancelTask` / `ListTasks` / AgentCard；
- 一个 context 同时一个 Task；
- 单 service 实例锁、单 Task DB 写者；
- core claim/lease/result 回传；
- Profile 提供默认 workspace；实例参数可覆盖。tools、autonomy、loops 由 Profile 决定；A2A 只绑定和传输；
- Profile 快照 fail-closed。

不做：

- 多 skill → 多 Profile 路由；
- `INPUT_REQUIRED` 可恢复提问；
- `SendStreamingMessage` / `SubscribeToTask` / push；
- 自动重试、任务迁移、跨实例共享 Task；
- 远端审批 UI；
- A2A 专用 loop 节点；
- 历史 legacy Task 导入；旧数据直接丢弃。

## 15 验证

单元/集成至少覆盖：

- `a2a.json` 解析、Profile 绑定、非法 Profile fail-closed；
- `SendMessage` 幂等：同一 `messageId` 两次只创建一个 Task；
- 一个 context 第二个 active Task 返回 `-32003`；
- `claim` CAS：两个 consumer 只能一个成功；
- `heartbeat` 续租、lease 过期标记 `FAILED`；
- `CancelTask` 后迟到 result 不覆盖 `CANCELED`；
- SSE replay：service 重启后从 `since` 继续；
- core 离线时 `GetTask`/`CancelTask` 可用，新 Task 保持 `SUBMITTED`；
- core 启动后 claim 并跑 turn，result 回传；
- `a2a.json` 不包含 Agent 策略字段；`workspace` 只作为实例覆盖。Profile 的 `tools` / `permissions.autonomy` / `loops` 被原样使用；
- effective workspace 按 `instance.workspace → profile.workspace → PROJECT_ROOT` 解析；显式路径非法时拒绝接入，Profile 缺省时落到项目根目录；
- AgentCard 的 name/description/version/skills 从 Profile 派生；version/skills 缺省分别为空串/空数组，不生成 `chat` 占位；
- Profile 显式 `autonomous` 生效；`default` 在 A2A 入口解释为 `autonomous`；
- Profile 显式 `supervised` 且实例没有交互通道时，启动校验拒绝，不挂起；
- `tools.mode:"all"` 不因 A2A 被额外拒绝；Profile 的 `selected` / `none` 被尊重；
- 错误公网 token 401，错误内部 token 401，`AGENT_SERVICE_TOKEN` 不能访问 A2A 内部端点；
- service 进程没有 `createCore` / `createStore` 引用；
- 同时启动 host 和 service 时，`data/store.db` 只有 host 一个写者，A2A Task 只在 `data/a2a/history-<id>.db`。

验收命令：

```bash
node --test test/a2a/*.test.js test/core/a2a/*.test.js
npm run verify:a2a
npm run verify
npm run graph
```

`verify-a2a-runtime.js` 做静态边界检查，并用真实 SQLite + HTTP 跑一遍 card → submit → claim → result → get；完整的 lease/cancel/replay 语义由 `test/a2a/*` 与 `test/core/a2a/*` 覆盖。`npm run graph` 必须保持 arch clean。

## 16 迁移与回滚

- `user/a2a.json` 成为 service 模式的唯一实例配置；旧 `a2a_instances` 表只服务 legacy direct。
- `a2a-server.js` 保留为兼容入口，但生产语义改为 service；旧 standalone 的 `createCore()` 路径移入 `core/a2a/direct.js`，仅测试/显式嵌入使用。
- 旧 Task 不迁移、不导入、不读取；service 以空 Task 库启动，旧 `a2a_tasks` / `a2a_messages` 只留在 legacy direct。
- 回滚：停 `services/a2a-run/cli.js`，恢复旧 standalone 入口；但旧入口会重新引入第二个 core，只应在没有 host 写 `data/store.db` 时使用。长期回滚应回到 service 模式，而不是双 core。
