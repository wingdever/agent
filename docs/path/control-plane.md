# 管理面抽象（Control Plane）设计与执行规划

状态：设计稿；CP-0..CP-5 已按本稿实施，CP-6（UI 目录页/通用确认与 G4 端到端）进行中。范围：G4 的前置工程；不改变现有业务实现。

## 1. 决策摘要

管理面抽象的目标不是“把设置页抽成组件”，而是把现有 14 个 RPC 域、94 条命令统一成一份**可授权、可确认、可审计、可被 Agent 调用**的命令契约。

`ControlPlane` 是唯一管理入口；RPC、UI、Agent 工具和未来的远程客户端都只是 adapter：

- UI 继续通过 `/api/call` 调用，但底层由 ControlPlane 执行；
- Agent 通过 `control_*` 工具调用同一份命令，不复制业务逻辑；
- 远程客户端使用 scoped token，不直接暴露内部 handler；
- 每条写命令都有 actor、风险等级、确认策略和审计记录。

一句话：**把“管理操作”从页面事件提升为稳定的控制面 API。**

## 2. 现状与问题

当前代码已经具备做这件事的基础：

- `core/rpc/registry.js` 负责命令注册、参数校验和 `handle()`；
- `core/rpc/index.js` 按目录自动发现 14 个 `handlers/*.js`；
- 共 94 条命令，覆盖 `agent / channel / config / catalog / flow / page / goal / interactions / turn / terminal / chat / workspace / session / message / step / call / control / host` 等管理面；`schedule` 目前通过现有工具面提供，不在 RPC 目录内。
- UI 通过 `ui/web/api.js` 的 `/api/call` 调用这些命令；
- 工具侧已有 68 个工具，但管理类工具基本缺失。

缺口也很明确：

1. `RpcRegistry` 的 descriptor 只有 `name / params / streaming`，没有 `scope / risk / actor / audit`；
2. `RpcRegistry.handle()` 直接执行 handler，没有命令级授权；
3. `core/transports/http.js` 的 `/api/call` 已加回环/token 门禁：默认只接受 loopback，配置 `AGENT_API_TOKEN` 后必须携带 Bearer 或 `X-Agent-Token`；远程 scoped token 仍未做；
4. UI、RPC、Agent 工具三套入口没有共享同一份管理契约；
5. `exec.agent` 仍把完整 Agent 实例交给工具，`Agent.shared` 里挂着 store 等服务，`requires` 不是完整的权限边界。

所以这件事的价值不在于“多一个抽象层”，而在于把管理能力变成**单一事实源**：同一份命令目录同时服务 UI、Agent、审计和未来的远程控制。

## 3. 目标与非目标

### 目标

1. **单一命令目录**：每条管理命令有稳定名称、参数 schema、领域、读写属性和风险等级。
2. **统一执行入口**：UI、Agent tool、RPC、远程客户端都经 `ControlPlane.invoke()`，不直接碰 handler。
3. **actor 与 scope**：请求必须带可信 actor；命令按 scope 做授权，默认拒绝。
4. **确认与审计**：高风险操作先预览、再确认；所有管理写操作产生可追溯审计。
5. **Agent 可调用**：提供 `control_list / control_describe / control_invoke` 工具，管理 Agent 不靠点页面。
6. **兼容现有 UI**：`/api/call`、`rpc.list`、现有命令名保持不变，迁移期间不破坏页面。

### 非目标

- 不是重写 94 个 handler 的业务逻辑；领域逻辑仍留在现有 handler / service。
- 不是企业级 IAM、多租户 RBAC 或完整 OAuth；当前只做本地优先的 actor + scope。
- 不是给每条命令生成一个工具；首版用一个通用控制工具，少量高频命令再做专用包装。
- 不是把 UI 删掉；UI 仍是观察、确认和人工兜底界面。
- 不是现在就开放公网远程管理；远程入口要等 token 和传输层认证完成。
- 不允许 Agent 自行确认高风险操作；确认必须由服务端签发 challenge，不能由模型传 `confirmed: true`。

## 4. 概念模型

| 概念 | 含义 |
| --- | --- |
| Command | 稳定的管理命令名，例如 `agent.upsert`、`channel.setAgent` |
| Descriptor | 命令元数据：参数、领域、kind、risk、scopes、确认、审计、暴露面 |
| Actor | 谁在调用：`ui` / `agent` / `remote` / `system` |
| Scope | 命令级权限，例如 `control.read`、`agent.write`、`permissions.admin` |
| Risk | `low` / `medium` / `high`；决定是否需要预览与确认 |
| Confirmation | 服务端签发的短期、一次性确认凭证 |
| Audit | 一次调用的 actor、命令、参数摘要、结果、diff |
| Adapter | RPC / UI / Agent tool / Remote 的入口适配层 |

执行链：

```text
UI / HTTP / IPC / Agent tool / Remote
                  |
             ControlPlane
      catalog / authorizer / confirmation / audit
                  |
            domain handler
                  |
       service / store / filesystem
```

`ControlPlane` 负责策略，不负责业务。`agent.upsert` 仍然调用现有 Profile 校验与写入逻辑；`channel.start` 仍然调用现有 ChannelService；ControlPlane 只决定“能不能调、要不要确认、怎么记录”。

## 5. 命令目录设计

### 5.1 单一事实源放在哪里

不先搬迁 94 个 handler。首版把 `core/rpc/handlers/*.js` 作为领域命令定义源，给 `rpc.define()` 增加元数据；`RpcRegistry` 变成 ControlPlane 的 RPC adapter。

这样做的好处：

- 不需要一次性移动 94 条命令，降低回归风险；
- 现有 handler 的 import、校验、错误语义保持不动；
- UI 的 `/api/call` 和命令名完全兼容；
- 等契约稳定后，再决定是否把目录改名为 `core/control-plane/commands/`。

目标形态：

```text
core/control-plane/
  index.js          # ControlPlane: register / invoke / list / describe
  descriptor.js     # descriptor 默认值与校验
  authorizer.js     # actor + scope + risk
  confirmation.js   # challenge 签发/消费
  audit.js          # 审计写入与脱敏
  adapters/
    rpc.js          # 兼容现有 RpcRegistry
```

### 5.2 Descriptor

每条命令至少包含：

```js
{
  name: "agent.upsert",
  domain: "agents",
  summary: "创建或更新 Agent Profile",
  params: payloadObject,
  kind: "write",                 // read | write | destructive
  risk: "medium",                // low | medium | high
  scopes: ["agent.write"],
  confirmation: "explicit",      // none | explicit | reauth
  expose: { ui: true, agent: true, remote: false },
  audit: { mode: "summary", redact: ["instructions", "apiKey"] },
  preview: optionalPreviewFn,
  handler: (core, params, ctx) => ...
}
```

默认值必须 fail closed：

- 缺少 `kind`、`scopes` 或 `expose` 的命令不允许注册；
- `expose.agent` 默认 `false`；
- 所有 `write` / `destructive` 默认 `audit.mode = "summary"`；
- `risk` 为 `high` 时默认 `confirmation = "explicit"`；
- `confirmation = "reauth"` 只用于权限、密钥类操作，首版可以先不实现，但目录里保留语义。

### 5.3 命令分类

现有 94 条命令按域先做如下默认分类；“Agent 首轮”不是永久权限，只是 G4 第一阶段允许暴露的面。

| 域 | 命令数 | 读命令 | 写/破坏性命令 | Agent 首轮 |
| --- | ---: | --- | --- | --- |
| `agent` | 4 | `agent.list/get` | `agent.upsert`、`agent.delete` | 读 + upsert；delete 不暴露 |
| `channel` | 5 | `channel.list` | `channel.start/stop/setAgent` | 读 + start/stop/setAgent，需确认 |
| `config` | 8 | `config.get`、providers/permissions 的 `get` | `config.set`、`providers.upsert`、`permissions.*.upsert` | 读 + `config.set`；权限写入首轮不暴露，CP-4 后仅 main 可调用 |
| `catalog` | 10 | 模型/技能/工具/循环/文件读取 | `loops.upsert` | 读；loops 写入暂不暴露 |
| `flow` | 8 | `flow.list/get/validate/nodeTypes/runs` | `flow.save/delete/run` | 读 + save/run，delete 需确认 |
| `router` | 17 | `router.state/tasks/workers` | `task_dispatch/task_continue/cancel/task_close/chat_*`、`bridge_start/bridge_stop/instance_create` | 读 + dispatch/continue；close 与 bridge_* 需确认 |
| `goal` | 6 | `goal.get` | `create/edit/pause/resume/clear` | 复用现有 goal 工具，不重复包装 |
| `interactions` | 6 | — | 审批、提问、计划审阅的应答 | **永不暴露**，只能 UI/用户 |
| `turn` | 4 | `turn.state/list` | `turn.pause/resume` | 只读；控制不暴露 |
| `terminal` | 3 | `terminal.panel.list` | `open/close` | 暂不暴露，已有终端工具 |
| `chat` | 2 | — | `chat.send/compact` | **永不暴露**，避免管理 Agent 自造隐藏会话 |
| `workspace` | 3 | `workspace.list` | `workspace.create/delete` | 只读 |
| `session` | 7 | `session.list/compactions/trajectory` | `session.create/update/delete/restore` | 只读；写/删不暴露 |
| `message` | 1 | `message.list` | — | 不暴露 |
| `step` | 1 | `step.list` | — | 不暴露 |
| `call` | 1 | `call.list` | — | 不暴露 |
| `control` | 4 | `catalog/describe/history` | `confirm` | 读对 Agent 开放；confirm 仅 UI |
| `host` | 7 | `session.list/get` | `session.create/close`、`chat`、`chat.cancel`、`interaction.respond` | **service only**，只给 ACP bridge 等外部适配器 |

高风险命令先保持 `expose.agent = false`，等审计和确认落地后再逐条打开；`config.permissions.*.upsert` 在 CP-4 审计完成后只对 main 管理 Agent 开放，并强制 `explicit` 或 `reauth` 确认，子 Agent 永不开放；首版没有独立 reauth 凭证，`reauth` 暂时等同于服务端 challenge + 用户批准：

- `agent.delete`
- `config.permissions.*.upsert`（CP-4 后 main 例外）
- `channel.stop`
- `router.task_close`
- `router.bridge_stop`
- `flow.delete`
- `turn.pause/resume`
- `interactions.*`
- `router.set_holder`

`schedule_*` 已经是独立工具面能力，首版不重复包装成控制面命令；G4 可以直接复用，后续需要统一审计时再把工具调用纳入控制面事件。

## 6. Actor 与授权

### 6.1 Actor 形状

```js
{
  kind: "ui" | "agent" | "remote" | "system" | "service",
  id: "local-ui" | "session:123" | "token:abc",
  sessionId: "123" | null,
  profileId: "main" | null,
  scopes: ["control.read", "agent.write"],
  tokenId: null
}
```

actor 由传输层或工具权限面注入，**绝不从 params 读取**。如果请求体里带 `actor` 字段，直接丢弃。

### 6.2 Scope 命名

沿用工具权限面的 `<domain>.<verb>` 风格，但控制面只保留少量粗粒度 scope：

- `control.read`：读目录、读资源、读审计；
- `agent.write`：Profile 创建/修改；
- `channel.write`：通道启停与绑定；
- `config.write`：普通配置与 provider；
- `permissions.admin`：权限策略写入；
- `flow.write`：Flow 保存与运行；
- `router.write`：Task 派发、继续、关闭；
- `turn.control`：暂停/恢复；
- `interaction.respond`：审批与提问应答，仅 UI。

命令的 `scopes` 必须被 actor scopes 完全覆盖才允许调用。读命令至少需要 `control.read`。

### 6.3 默认 actor

- **本地 UI**（HTTP loopback / IPC）：`kind=ui`，拥有管理写 scope；高风险命令仍要确认。
- **管理 Agent**：`kind=agent`，由 main profile 承担；首版只给 `control.read` + 上表“Agent 首轮”中的写 scope。
- **普通子 Agent**：默认无控制面 scope，除非 Profile 显式授予。
- **远程客户端**：`kind=remote`，由 Bearer token 映射到 scope；首版不开放。
- **service 适配器**：`kind=service`，仅 `host.session` / `host.chat` / `host.interaction`；用于 ACP bridge，不构造 UI 的 `*`。

### 6.4 传输层

控制面授权不等于传输层认证。分两步：

1. **CP-1 先做内部授权**：RPC handler 接收 actor，工具从 session 派生 actor；本地 UI 走 loopback trust。
2. **CP-2 再补传输认证**：`/api/call` 支持本地 token / Bearer；远程 token 映射 scope；`Origin` 校验；未认证请求拒绝。

公网部署前必须完成第 2 步；只做 ControlPlane 授权、不做传输认证，仍然不是安全的远程管理面。

## 7. 确认协议

高风险命令不直接执行。统一使用服务端 challenge：

```text
control.invoke({ command, params, dryRun: true })
  -> { status: "preview", preview, confirmationId }

control.confirm({ confirmationId })
  -> { status: "ok", result }
```

规则：

- challenge 绑定 `actor + command + params hash`，参数变了就失效；
- 一次性消费，TTL 5 分钟；
- `dryRun` 不允许产生副作用；handler 没有 preview 能力时，至少返回结构化摘要；
- UI 用通用确认弹窗展示 `preview`；
- Agent 工具收到 `confirmation_required` 后，调用 `exec.requestApproval` 展示预览，用户批准后才在内部调用 `confirm`；
- 模型不能直接调用 `control.confirm`，也不能传 `confirmed: true` 绕过；
- 语音场景先复述关键参数，用户明确确认后才执行。

首版可以先只对 `risk=high` 强制确认；`medium` 先记录审计，后续再收紧。

## 8. 审计、Diff 与回滚

### 8.1 审计表

新增 `control_audit`，append-only：

| 字段 | 说明 |
| --- | --- |
| `id` | 审计 id |
| `ts` | 时间 |
| `actor_kind` / `actor_id` | 调用者 |
| `session_id` / `profile_id` | 关联会话与 Profile |
| `command` | 命令名 |
| `kind` / `risk` | 命令属性快照 |
| `params_json` | 脱敏后的参数 |
| `status` | ok / denied / failed / confirmation_required |
| `error` | 失败原因 |
| `before_digest` / `after_digest` | 变更前后摘要 |
| `diff_json` | 结构化 diff（可选） |
| `confirmation_id` | 关联确认凭证 |

### 8.2 脱敏

下列字段默认不落明文：

- `apiKey`、`token`、`password`、`secret`、`authorization`、`headers`；
- Profile 的完整 `instructions` 只存摘要或 hash；
- 任何用户提供的凭证、Cookie、私钥。

脱敏在 ControlPlane 层做一次，domain handler 不再各自处理。

### 8.3 Diff 与回滚

首版只要求：

- `agent.upsert`、`config.set`、`channel.setAgent`、`flow.save` 返回 `before/after` 摘要；
- 审计记录 diff；
- Profile 和普通配置支持“把上一次变更写回”的恢复动作。

`agent.upsert` 当前是四次顺序 `writeFileSync`，在开放 Agent 写入前必须先做成临时目录 + rename 或等价原子写；否则 ControlPlane 只能记录“半套配置”，无法可靠回滚。

## 9. Agent 工具面

新增工具包：

```text
tools/control/
  control_list/       # 列出当前 actor 可见的命令
  control_describe/   # 读取单条命令的参数 schema 与风险
  control_invoke/     # 执行命令，内部走 ControlPlane
  control_history/    # 读取审计（可选）
```

权限标签：

- `control.read`：`control_list`、`control_describe`、`control_history`；
- `control.manage`：`control_invoke`。

关键约束：

- 工具不接收 `actor` 参数；由 `sessionId + profileId` 生成 actor；
- `control_invoke` 的 handler 只调用 `core.controlPlane.invoke()`，不直接调用 RPC handler；
- `control.confirm` 不暴露为工具，只作为 ControlPlane 内部方法由工具适配层在用户批准后调用；
- 通用工具先覆盖全部命令；只有模型确实难用的高频命令，才加专用包装，避免 94 个工具。

## 10. 分阶段执行规划

| 阶段 | 工作 | 主要交付 | 退出条件 |
| --- | --- | --- | --- |
| CP-0 目录冻结 | 盘点 94 条命令，补 kind/risk/scope/expose，确定首轮 Agent 暴露面 | 命令矩阵、descriptor 规范 | 94 条命令全部有元数据，无遗漏 |
| CP-1 控制面骨架 | 新建 `core/control-plane`；`RpcRegistry` 改为 adapter；本地 actor | `register / invoke / list / describe`，RPC 兼容 | 现有 UI 命令行为不变；读命令 parity 测试通过 |
| CP-2 授权门 | actor 注入、scope 检查、默认拒绝；补 `control.catalog` | authorizer、denied 错误语义 | 未授权调用在执行 handler 前被拒绝 |
| CP-3 确认 | preview、challenge、confirm；一次性与参数绑定 | 确认协议、UI 通用弹窗 | 高风险命令无确认不能执行；挑战不可重放 |
| CP-4 审计 | `control_audit` 表、repository、脱敏、diff | 审计与 `control.history` | 每个写命令有审计；凭证不落明文 |
| CP-5 工具化 | `control_*` 工具包、`control.read/manage` grant、actor 注入 | Agent 可列目录、读 schema、执行命令 | 管理 Agent 可完成 Profile/通道/配置/任务的第一批操作 |
| CP-6 UI 与 G4 验收 | UI 走统一确认；管理 Agent 端到端；文档 | 无页面完成闭环的验收记录 | 对话完成“建 Profile → 绑通道 → 改模型/权限 → 建定时 → 派 Task → 看报告” |

依赖关系：

```text
CP-0 -> CP-1 -> CP-2 -> CP-3
        |        |
        |        +-> CP-4
        +------------> CP-5 -> CP-6
```

### 建议的首批任务包

1. **CP-00 命令盘点**：输出 94 条命令的 `domain / kind / risk / scope / expose` 表；先冻结 `interactions`、`chat`、`turn` 为 UI-only。
2. **CP-01 descriptor 与注册**：扩展 `rpc.define` 元数据；启动时校验缺字段；补 catalog snapshot 测试。
3. **CP-02 ControlPlane 骨架**：实现 `invoke`；`RpcRegistry.handle` 委托；保留 `rpc.list` 形状。
4. **CP-03 actor/authz**：本地 UI、main Agent、子 Agent、remote 四种 actor 测试；默认拒绝。
5. **CP-04 confirmation**：challenge 存储与 TTL；参数 hash 绑定；UI 通用确认。
6. **CP-05 audit**：schema fragment + repository + 脱敏；写命令审计。
7. **CP-06 tool pack**：`control_list/describe/invoke`；不给 `exec.agent` 传 actor。
8. **CP-07 G4 E2E**：管理 Agent 场景；语音后置，先做文本闭环。

## 11. 验收标准

- 94 条命令全部有 descriptor；缺失元数据启动即失败；
- `rpc.handle` 与 `control.invoke` 对读命令结果一致；现有 UI 不回归；
- 未授权 actor 在 handler 执行前被拒绝，且不产生副作用；
- 高风险命令必须拿到服务端 challenge；challenge 一次性、参数绑定、超时失效；
- 所有管理写命令有审计记录；`apiKey/token/password` 不出现在审计参数里；`chat` 与 `interactions` 保留自身会话/审批记录，不纳入控制面审计；
- Agent 工具不能伪造 actor，不能直接调用 `control.confirm`；
- G4 文本闭环通过：创建 Profile、绑定通道、改模型/权限、建定时任务、派发 Task、读取报告，全程不打开配置页；
- `npm run verify` 通过，现有测试基线不退化；架构扫描仍为未解析依赖 0。

## 12. 风险与待定

| 风险 | 处理 |
| --- | --- |
| 94 条命令一次性改造过大 | 先加元数据，不搬目录；按域分批打开 `expose.agent` |
| 模型伪造确认 | challenge 服务端签发，绑定 actor/params，一次性消费；工具不暴露 confirm |
| `agent.upsert` 非原子写 | 已改为临时目录 + rename / 回滚，见 `writeProfileAtomically` |
| 审计泄露凭证 | 统一脱敏，测试覆盖 apiKey/token/password |
| 远程入口被误开 | CP-2 只做内部授权；公网 HTTP 认证独立门禁，未完成不暴露 |
| 工具数量爆炸 | 通用 `control_invoke` 为主，专用包装只做高频命令 |
| 权限模型过度设计 | 首版只做 `control.read` + 域写 scope；不做完整 RBAC |

待定但不阻塞 CP-0/CP-1：

- `control.read` 是否细分为 `control.catalog.read` 与 `control.audit.read`；
- 审计保留周期与是否落独立文件；
- 哪些高频命令需要专用包装；
- 是否把 `core/rpc/handlers` 最终改名为 `core/control-plane/commands`。

## 13. 边界复述

这不是“给 UI 加一个后台 API”，也不是“让 Agent 直接改文件”。它的边界是：

- 管理操作必须有稳定命令名和 schema；
- 调用者必须是可信 actor；
- 授权在执行前完成；
- 高风险操作必须确认；
- 写操作必须审计；
- UI 和 Agent 共用同一份命令，不复制业务逻辑。

按这个边界实施，G4 才是“给控制面加一个对话入口”，而不是“再做一套管理后台”。
