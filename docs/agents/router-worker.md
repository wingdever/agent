# router-worker

## 1 范围

page 不是可创建的领域实体，而是有且只有一个的交互区域。human 与 agent 在这里共同治理：router 角色可以由 human 接管，也可以由 agent 接管，worker 在这个区域里接收任务并回报结果。human、agent、worker 都在 page 下，共用同一份 Task/Assignment/Report。

page 的可变状态只有两项：`router_holder` 和治理会话绑定，存在 `user/router.json`；工作本身存在 `router_*` 表里。没有选 page 或建 page 的动作。

worker 不是子代理。子代理是本项目会话树里的本地会话：它从父会话派生 profile、继承权限门、结果以结算通知回灌父会话。worker 是外部进程：它有独立的 ACP session 和 cwd，不继承治理会话的 profile 或上下文，不在 `subagents` 控制面树里，执行工具时不经过本项目的权限门。

Task 是持续线程，Assignment 是这个线程中的一次执行。同一 Task 的多个 Assignment 复用同一个 ACP session，因此可以在原 Worker 上继续推进；不同 Task 即使落在同一个 Worker 也使用不同 session。仍不提供 `interrupt` 中断，也不实现 Source、Trigger、Thread、Eval、Policy、Mandate、Subscription 这些事件与授权概念。

## 2 领域模型

### 2.1 交互区域

`user/router.json` 保存 `router_holder`（`agent` 或 `human`）和 `governance_session_id`。治理会话是 agent 接收 Report、调用派工工具的会话，由路由页进入时绑定当前会话。human 通过 UI 访问同一个区域，不经过该会话。

### 2.2 Task

一个 Task 是一次授权工作的记录，持有标题、自足的初始 prompt、工作目录和状态。状态为 `open` 或 `ended`：Report 只结束 Assignment，Task 保持 `open`；只有 `router_close` / `router.task_close` 显式关闭后才变为 `ended`。所有 Task 都属于这唯一的交互区域，不需要归属列。

### 2.3 Assignment

Assignment 把 Task 绑定到一次外部 worker 运行，字段包括 `worker_id`、ACP session id、停止原因和状态。状态从 `pending` 开始，结束时为 `ended`。Task 与 Assignment 分开：一条 Task 可以有多条 Assignment，第一条由 `router_dispatch` 创建，后续由 `router_continue` 追加；同一 Task 的 Assignment 共享 `sessionKey = task:<taskId>`，RouterRuntime 拒绝同一 Task 同时存在两个 active Assignment。

网桥不向 worker 会话注入 MCP server，也不生成 Assignment token；CodeBuddy 仍使用自己的工具、配置和账号环境。

### 2.4 Report

Report 是网桥从一次 ACP turn 得出的最终结果，包含 `status` 和 `summary`，以及 human 验收时写入的 `reviewed_at` 和 `reviewed_by`。状态取 `ready`、`blocked`、`failed`、`dropped`。

`summary` 就是 CodeBuddy 最后输出的 assistant 文本；网桥不再要求 worker 额外调用 `router_report`，也不向它挂 MCP server。ACP `session/new` 显式传 `mcpServers: []`，只满足协议字段，不注入任何 server。状态由 ACP `stopReason` 与最终文本推导：

- `end_turn` 且有最终文本：`ready`；
- `max_tokens` / `max_turn_requests`：`blocked`；
- `refusal`：`blocked`；
- `cancelled`、ACP 请求失败、进程启动失败：`failed`；
- 正常结束但没有最终文本：`blocked`。

推导走同一落库和分流路径，保证每条 Assignment 最终只有一条 Report。

### 2.5 router_holder

`router_holder` 取 `agent` 或 `human`，决定交互区域与 agent 治理会话之间是否通信。holder 是区域的当前状态，不是会话的附属属性；切换写入 `user/router.json` 并触发治理会话的暂停或恢复。

### 2.6 worker type 与实例

worker type 决定怎么驱动，实例绑定一个 workspace。codebuddy 是唯一的 type；同一 workspace 可以建多个实例，实例序号在 workspace 内递增。实例用二元组 `(workspace_id, instance)` 标识，不用全局 id。

type 模板在 `assets/router/workers/<type>.json`，字段包括 `name`、`description`、`command`、`args`、`env`、`host`、`endpoint` 和 `bridgePort`。实例配置在 `user/router/workers/<type>/<workspace_id>/<n>.json`，保存 `workspace` 路径并可覆盖 `args` / `env`，`env` 与模板合并。路由页「从工作区新建实例」选一个已注册工作区，写入该工作区下的下一序号。

所有实例共用一个 type 级网桥进程和同一个 endpoint；实例只决定 ACP 进程的 cwd 与 args/env。`router.workers` 按实例列出可选目标，派工与开会话传 `(workspace_id, instance)`，Assignment 记录实例的内部 id。`cwd.machine` 只描述路径归属，不等于 endpoint 的连通方式；worker 与网桥始终同机。

## 3 架构

```mermaid
flowchart LR
  subgraph P["page：唯一交互区域"]
    H["human / UI"] --> RPC["派工 RPC"]
    A["agent / 治理会话"] --> T["router_dispatch"]
    RPC --> RT["RouterRuntime"]
    T --> RT
    HOLD["user/router.json<br/>router_holder"] --> RT
    RT --> DB[("store<br/>Task / Assignment / Report")]
  end

  subgraph B["worker bridge 进程：codebuddy 单例 systemd user unit"]
    BC["bridge HTTP/SSE"] --> BR["bridge runtime<br/>报告历史 SQLite WAL"]
    BR --> WD["ACP client → codebuddy --acp"]
  end

  RT -->|"POST /assignments"| BC
  BR -->|"SSE report frames"| RT
  DB -->|"holder=agent 时回灌"| A
  DB -->|"holder=human 时在 UI 呈现"| H
```

代码落点：`core/router/router-service.js` 读取 `user/router.json` 并维护 holder 与治理会话绑定，`core/router/runtime.js` 是 RouterRuntime，`core/router/bridge-client.js` 是 router 侧的网桥客户端，`core/rpc/handlers/router.js` 是 human 侧入口，`tools/router/dispatch/` 是 agent 侧派工工具。`services/worker-bridge/cli.js` 是网桥 CLI，`lib/worker-service/runtime.js` 是网桥运行时，`lib/worker-service/acp-session.js` 是持久 ACP 会话句柄，`acp-client.js` 是 one-shot 兼容层，`chat-session.js` 是直接对话会话，`lib/worker-driver/final-report.js` 把 ACP 终态映射为 Report。治理会话的暂停与恢复复用 `docs/runtime/turn-pause.md` 的机制。

RouterRuntime 不直接 spawn worker 进程：启停经 `core/router/bridge-manager.js` 调用 `systemctl --user start/stop agent-bridge.service`，unit 在 `~/.config/systemd/user/agent-bridge.service`，一个 codebuddy 网桥服务全部实例，进程独立于 core、core 重启不影响它。派工请求带 `(workspace_id, instance)` POST 给网桥，网桥按实例配置启动 ACP 会话，收集 CodeBuddy 的最终 assistant 文本，写入自己的报告历史，经 SSE 推回 router。router 收到 Report 后写入自己的 store 并按 `router_holder` 分流。两个进程各写各的库，没有共享 db。网桥不挂 MCP server，因此 CodeBuddy 的工具列表和环境保持原样。

网桥以运行 core 的 OS 用户跑在 user systemd 下，只有一个 unit；`Restart=on-failure` 让崩溃自动拉起，手动停止后不再拉起。端点用 bearer token 鉴权，token 文件与 channel service 同模式（0600）。`host=0.0.0.0` 时网桥会监听所有网卡，只应在防火墙白名单、SSH 隧道或 VPN 后面使用；`router.workers` 不下发 token。治理会话的暂停与恢复仍由 router service 负责。

## 4 一轮任务的流程

1. 派工方提交 `description`、`prompt` 和可选 `cwd`。agent 从治理会话调用 `router_dispatch`，human 从路由页调用派工 RPC，两者进入同一个 `RouterRuntime.dispatch()`
2. `cwd` 是 `{ path, machine }` 描述符，不是裸字符串。`machine: "host"` 表示路径属于 router/Cur 主机，由 router 按自己的默认目录解析成绝对路径；`machine: "remote"` 表示路径属于 worker/网桥主机，router 原样透传
3. `RouterRuntime.dispatch()` 创建 Task 和第一条 Assignment，把带 `assignmentId`、`cwd` 描述符、`(workspace_id, instance)` 和 `sessionKey=task:<taskId>` 的派工请求 POST 给网桥。网桥按实例取 args/env 与默认 cwd，按 `sessionKey` 取或新建 ACP 会话，再发一轮 `session/prompt`
4. CodeBuddy 在自己的环境里完成任务；网桥只收集 `agent_message_chunk` 拼成的最终 assistant 文本，并在同一 Task 的下一轮复用该 ACP 会话
5. 网桥按 ACP `stopReason` 和最终文本生成 Report，写入自己的报告历史并通过 SSE 推回；router 收到后写入 `router_reports` 和 `router_assignments.acp_session_id`，只把 Assignment 标为 `ended`，Task 保持 `open`，再按 `router_holder` 分流
6. 没有最终文本时，Report 为 `blocked`；ACP 失败或取消时为 `failed`，仍走相同路径
7. 需要继续时，`router_continue` 在同一 Task 下追加 Assignment，复用 `task:<taskId>` 会话，并携带上一轮 `acp_session_id` 作为 `resumeSessionId`；网桥内存中没有该 key 时尝试 `loadSession`，失败则新建会话并在 Report 中标记 `sessionReplaced`。`router_close` 显式结束 Task 并调用网桥关闭对应 Task 会话

回灌文本首行说明 worker 名称和 `status`，其后是 Report 的 `summary`，再附 Task/Assignment 编号和 `router_continue` 提示。治理会话正在轮次中时，结果作为 `source=router-report` 的输入进入 `next-step` 队列，由下一个 step 边界领取；治理会话空闲时，以 `inputSource=router-report` 的用户消息起一轮。

## 5 直接对话

路由页提供与 Task 委派并存的第二种交互：human 选一个 worker 开会话，像聊天一样多轮来回。对话不创建 Task，也不产生 Report；想把对话变成任务，走派工表单。

开会话时网桥启动 ACP 进程并保活，一个 session 可多次 `session/prompt`。worker 的文本与推理经 ACP `sessionUpdate` 投影成 `chat` 帧，沿 SSE 推给 router，再由 `router.subscribe` 转给 UI；一轮结束时推 `chat_end` 帧带 `stopReason`。会话由 `router.chat_close` 关闭并终止 worker 进程。

直接对话与 `router_holder` 无关：human 随时可以开会话，不受 agent 是否接管 router 的影响；对话消息不进入 agent 治理会话，也不回灌给它。会话只存在网桥进程内存里，网桥重启即丢失，不做持久化。

## 6 角色接管

`router_holder=agent` 时，治理会话正常收发。agent 接收回灌的 Report，调用 `router_dispatch` 派工。

`router_holder=human` 时，治理会话暂停收发，agent 不再接收 Report，也不再能派工。已派出的 worker 不受影响，继续跑完；它们的进展经 `router.subscribe` 实时显示在路由页，Report 只写入交互区域，由 human 在 UI 查看，不回灌治理会话。human 可以用 `router.cancel` 终止在跑的 Assignment。agent 侧停止的是与区域的通信，不是 worker 的执行。

human 交还角色时，治理会话原地恢复，保留原会话与历史。agent 从 store 读取暂停期间累积的 Task 和 Report，按当前状态继续治理，不依赖人工交接文本。正在运行的 Assignment 不因交接而重启或中止。

## 7 入口

### 6.1 router_dispatch

`router_dispatch` 是 fire-and-forget 的 agent 侧派工工具，返回 `started worker-<task id>`，不等待 worker 完成。参数与约束：

| 参数 | 必填 | 说明 |
|---|---|---|
| `description` | 是 | 任务的简短描述，3–5 个词，用于显示 |
| `prompt` | 是 | 完整的自足任务描述；worker 看不到治理会话的上下文 |
| `cwd` | 否 | 工作目录描述符 `{ path, machine }`。`machine="host"` 表示路径在本机（router/Cur），由 router 解析；`machine="remote"` 表示路径在 worker/网桥主机，由网桥解析。省略则用网桥进程目录 |

`router_continue` 在同一 Task 上追加 Assignment，参数为 `task_id` 与新的 `prompt`；它复用 Task 的 worker、cwd 和 `task:<taskId>` 会话，不创建新 Task。`router_close` 以 `task_id` 显式结束 Task；Report 不会自动关闭 Task。

工具位于 agent 工具组，声明 `router.dispatch` grant。grant 在 tool-execute 节点由 `routerDispatch` / `routerContinue` / `routerClose` 提供，注入事件回调、治理会话上下文和默认工作目录。`router_holder=human` 时工具拒绝派工和续派。工具本身经过常规的权限门；worker 进程内的工具调用不再经过这道门。

system prompt 对 router 和 subagent 的选择做了区分：独立、需要外部权限的工作用 `router_dispatch`，需要留在当前 harness 内、继承权限的工作用 `subagent` 或 `subagent_fork`。

### 6.2 human 侧 RPC

UI 通过 RPC 调用同一个 `RouterRuntime.dispatch()`，参数与 agent 侧一致，调用方标记为 human。派工结果写入 store 后在 UI 呈现，不进入治理会话。这条路径与 `router_dispatch` 共用 Task/Assignment/Report 的创建、执行与回报逻辑，只有入口和结果呈现不同。

human 侧还有 `router.state`、`router.bind_session`、`router.workers`、`router.instance_create`、`router.tasks`、`router.task_continue`、`router.task_close`、`router.review`、`router.subscribe`、`router.cancel` 以及直接对话的 `router.chat_open`、`router.chat_prompt`、`router.chat_close`：前四者读取区域状态、绑定治理会话、列出可选 worker 与读取 Task/Assignment/Report 视图（`router.tasks` 还附带每个 Task 的 Assignment 时间线），`router.task_continue` 在同一 Task 下追加 Assignment，`router.task_close` 显式结束 Task，`router.review` 把 `reviewed_at` 和 `reviewed_by` 写入 Report，`router.subscribe` 是流式 RPC，把网桥推来的 `report` 和聊天帧转给 UI，`router.cancel` 调网桥的取消端点终止在跑的 Assignment。验收只改变报告上的事实，不改变 Task 状态。`router.instance_create` 从已注册工作区建新实例，序号在该工作区内递增。派工 RPC 与 `router.chat_open` 传 `(workspace_id, instance)`；agent 侧 `router_dispatch` 可省略，多实例时必须显式指定。

`router.workers` 为每个实例附带 `bridge: { online }`。core 在被调用时对实例的 `endpoint` 发一次带 bearer token 的 `/health` 探测（1.5s 超时），并发汇总；token 只用于探测，不随列表下发。探测 client 按 endpoint 缓存，与派工用的 SSE 订阅 client 分开，查询状态不会启动报告订阅。UI 只在进入路由页和点「刷新状态」时触发探测，不定时轮询，周期刷新只取任务进度。离线实例在列表里标出并给出启动命令，派工与开会话入口随之置灰。

路由页的 bridge 管理区只有一行 CodeBuddy 网桥，提供启动与停止，对应 `router.bridge_start` 和 `router.bridge_stop`（均无参）：UI-only、destructive、explicit 确认、full 审计，agent 与 remote 不可调用。停止要求任意实例都没有活跃 Assignment，否则服务端拒绝、UI 禁用按钮并提示先取消任务——网桥停机时会 abort 在途请求而不发 Report，先拦截可以避免 router 侧留下永不结算的 pending。启动后只探一次 `/health`，仍未就绪就提示"启动中，请稍后刷新"，不引入轮询。

## 8 权限与安全边界

worker 以 bypass 模式运行，能读写文件、执行命令、访问网络。router 不实现沙箱，工具直接操作真实系统；worker 的权限边界由 CodeBuddy 侧配置决定，不由本项目决定。

由此产生几条约束：

- 派工 prompt 必须禁止 worker 再派 subagent，禁止破坏性操作和外发动作（push、发消息等），并把工作限制在任务目录内。这些是 prompt 约束，不是执行层强制。
- 网桥不向 worker 注入 MCP server 或 Assignment token；CodeBuddy 的工具、MCP 配置和账号环境保持原样。`router.workers` 不向 UI 下发 `bridgeToken`，网桥 HTTP token 只留在主进程。
- Report 的可信度依赖 CodeBuddy 的最终文本。没有 review 或 PR 校验环节，看到 `ready` 不等于工作真的完成；summary 里的证据可以缓解，但不能替代校验。
- 需要更强隔离时，把 worker 放到受限的 CodeBuddy 权限档，而不是在本项目里加一层假的沙箱判断。
- 一个 worker 是完整的 CodeBuddy 会话，token 开销高于本地子代理。

## 9 存储

工作事实由 `core/storage/schema/router.js` 定义，按域片段加入全局 schema：

| 表 | 关键列 | 用途 |
|---|---|---|
| `router_tasks` | `title`、`prompt`、`cwd_path`、`cwd_machine`、`status` | 持续 Task 线程；`open` 可续派，`ended` 已关闭 |
| `router_assignments` | `task_id`、`worker_id`、`acp_session_id`、`status`、`stop_reason` | 一次 worker 运行的绑定 |
| `router_reports` | `assignment_id`、`status`、`summary`、`reviewed_at`、`reviewed_by` | 最终输出与验收 |

网桥另有自己的报告历史（SQLite WAL，位于 `data/workers/reports-codebuddy.db`，所有实例共用），记录 `assignment_id`、`status`、`summary`、`acp_session_id`、`session_key`、`resumed`、`session_replaced`，用于跨进程重连后的 SSE 重放；它是网桥的本地事实，不影响 router 的 store。启动时用 `PRAGMA table_info` 检查并补齐新增列。

区域状态不在库里：`user/router.json` 保存 `router_holder` 与 `governance_session_id`，`user/router/workers/<type>/<workspace_id>/<n>.json` 保存各 workspace 的实例配置，默认 type 模板在 `assets/router/workers/`。开发期改结构直接改 DDL 并重建 `data/store.db`，不写迁移。三张工作表的读写由 `core/storage/repositories/router.js` 承担：创建 Task/Assignment、续派、关闭 Task、结算 Report、列任务与验收都走 `store.run("router.*")`；结算按 Assignment 幂等，`router_reports` 有唯一索引。所有写操作走 store 的进程内串行链，不引入跨进程租约。

## 10 生命周期与失败

RouterRuntime 持有活跃 Assignment 表，并按 taskId 阻止同一 Task 并发续派。`cancel()` 向网桥发取消请求，由网桥对 ACP turn 发 `cancel`；`dispose()` 先停止 SSE 订阅，再取消活跃 Assignment、关闭 human chat，等待在途收尾完成。Task 的持久 ACP 会话归网桥管理，不随 Router 退出而结束。`openAcpSession` 有 30 分钟墙钟超时；超时或 ACP 传输错误会把 session 标记为 unhealthy，取消该轮并生成 `failed` Report，网桥关闭该会话，下一次续派自动新建。

worker 启动失败、ACP 协议错误都会进入 `failed` Report，不向派工方抛异常。治理会话暂停期间，Report 仍写入 store；交还后由恢复的会话读取。治理会话已删除时 Report 回灌丢弃并记录告警，不暂存、不补发。
