# 架构回顾（2026-11-30）

> 范围：当前工作树的分层、组合根、控制面、工具权限面、传输入口、存储与验证门禁。
> 性质：现状评审与改造建议，不是新的架构规范。规范仍以根目录 `arch.md` 为准。
> 基线：当前**未提交工作树**，不是 HEAD `7355c2d`。工作树同时包含 control-plane、
> Router/Bridge、Profile、Storage、UI 等多批改动，本文不把任何一批改动视为已交付版本。

## 1 结论

这个项目已经过了“补架构”的阶段。外层依赖方向、core 子域公共 API、工具插槽、RPC
发现、控制面和验证套件都已经成立。当前主要矛盾不是目录怎么拆，而是**运行时信任边界
还没有变成可执行契约**：

- 静态架构扫描全绿，但 HTTP 与终端 WebSocket 仍把 loopback 当成信任边界。
- actor 的默认值是本地 UI owner，而不是“缺失即拒绝”。
- `exec.agent` 仍暴露完整 Agent 实例及其服务，`requires` 只是建议，不是权限边界。
- 单写者存储约束只写在部署文档里，没有进程锁或租约强制。
- 控制面的 reauth 和远程 scoped token 仍是设计语义，不是现实现实。

因此，**不建议继续拆目录、加层级或引入 DI 容器**。优先把已有的架构承诺变成可执行
契约，再处理真正的单体与产品闭环。

## 2 调查方法

本次只做只读勘察与验证复核，没有提交 Git。

- 阅读 `arch.md`、`docs/README.md`、`docs/runtime/control-plane.md`、
  `docs/path/control-plane.md`、`docs/agents/capabilities.md`、
  `docs/history/architecture-review.md`、`docs/ops/cloud-deployment.md`。
- 实测依赖图：`node scripts/graph/scan.js`。
- 实测全量门禁：`npm run verify`。
- 用依赖图统计 core 跨子域边，并区分是否经目标 `index.js`。
- 检查关键实现：`core/transports/http.js`、`core/transports/terminal-ws.js`、
  `core/control-plane/index.js`、`core/rpc/registry.js`、
  `core/loops/nodes/tool-execute/run.js`、`core/storage/store.js`、
  `core/index.js`、`launcher.js`、`acp-server.js`、`a2a-server.js`、
  `ui/web/chat-tab.js`、`ui/web/control-ui.js`。
- 统计关键文件规模、工具 `requires` 分布、命令策略分布与 G4 契约测试。

## 3 现状证据

### 3.1 健康面

| 指标 | 当前值 | 判断 |
|---|---|---|
| 文件依赖图 | 394 nodes / 550 edges；import 465、dynamic 85；unresolved 0 | 规模可控，无解析缺口 |
| 架构规则 | 15 条（12 条静态 + 3 条 core 动态规则），0 违规 | 层间边界有效 |
| core 跨子域 import | 20 条，全部经目标子域 `index.js` | 旧评审中“9 条走内部文件”的问题已收敛 |
| 组合根 | `core/index.js` 255 行 | 没有膨胀 |
| 存储 | `core/storage/store.js` 221 行；`core/storage/repositories/` 13 个 repository | 旧 1472 行单体已拆开 |
| 控制面 | 87 条命令、13 个域；strict 启动 | 统一命令契约已落地 |
| 工具 | 68 个实际加载；53 个声明 `requires`，15 个为空 | 严格 `exec` 已覆盖，但见 R5 |
| UI feature | 14 views、20 init、4 boot | 视图注册表可控 |
| 验证 | 748 tests / 745 pass / 3 skipped / 0 fail | 当前全绿 |

### 3.2 已兑现的旧账

对照 `docs/history/architecture-review.md` 的 F1–F6：

| 旧议题 | 当前状态 | 说明 |
|---|---|---|
| F1 能力面 | 大部分落地 | 68 个工具走严格 `exec`；53 个声明 `requires`；但 `exec.agent` 仍是逃生口 |
| F2 存储单体 | 主体完成 | `store.js` 拆为连接 + 原语 + facade，域逻辑进 13 个 repository；迁移与单写者约束未完 |
| F3 生命周期 | 完成 | `core/index.js` 用 `Lifecycle` 反向释放；`launcher.js` 统一调用 `core.dispose()` |
| F4 turn 语义 | 本次未重新验证 | 不纳入本文结论 |
| F5 规则覆盖 | 完成并扩展 | 新增 core 子域、core 根级、core 运行时三条动态规则；20 条跨域边全部经 `index.js` |
| F6 测试与文档 | 测试门禁增强，文档仍有漂移 | `npm run verify` 覆盖 graph/registry/features/process/patch/secret；历史基线与 control-plane 文档未同步 |

### 3.3 控制面现状

- 命令策略表：`core/control-plane/policy.js`，87 条策略，按域覆盖 read/write/destructive。
- 执行链：`RpcRegistry.handle → ControlPlane.invoke → authorize → confirmation →
  execute → audit → domain handler`。
- actor：UI 为 `{kind:"ui", id:"local-ui", scopes:["*"]}`；main Agent 有 8 个管理
  scope；子 Agent 默认空 scope。
- 确认：5 分钟 TTL、一次性、绑定 actor kind/id + 命令 + params hash；`control.confirm`
  只暴露给 UI；Agent 侧 `control_invoke` 走 `interaction.approval` 后消费 challenge。
- 审计：`control_audit` 表，append-only；参数递归脱敏；审计失败只 warn。
- 工具面：`control_list`、`control_describe`、`control_history`、`control_invoke`。
- UI：`control-ui.js` 从 `control.catalog` 动态渲染域/命令/schema；现有业务表单还没有
  全部改为由 catalog 生成。

这套控制面本身是健康的，问题不在“有没有统一入口”，而在**入口之外的传输与运行时
权限仍有旁路**。

## 4 风险清单

| ID | 级别 | 风险 | 主要证据 |
|---|---|---|---|
| R1 | P0 | HTTP 管理面把 loopback 当信任边界，CORS 反射任意 Origin，单 token 等于完整 UI owner | `core/transports/http.js` |
| R2 | P0 | 终端 WebSocket 无 token/Origin 校验，已有终端可被读取和写入 | `core/transports/terminal-ws.js` |
| R3 | P1 | actor 默认 fail-open：缺失 actor 自动成为本地 UI `*` | `normalizeActor(null)`、IPC transport |
| R4 | P1 | RPC handler 可覆盖策略字段，strict 只保证“有策略”，不保证策略不可改写 | `core/rpc/registry.js` |
| R5 | P1 | `exec.agent` 暴露完整 Agent 与服务，`requires` 不是完整权限边界 | `tool-execute/run.js`、`core/agent.js` |
| R6 | P1 | reauth 只是 explicit challenge；远程只有 3 条只读命令，无 scoped token | `policy.js`、`docs/runtime/control-plane.md` |
| R7 | P1 | 单写者存储没有代码强制；多个 core 入口可打开同一个 `data/store.db` | `store.js`、`launcher.js`、`acp-server.js`、`a2a-server.js` |
| R8 | P2 | schema 没有 migration ledger，变更意味着新库 | `store.js` 的 schema 注释 |
| R9 | P2 | UI 单文件过大、无浏览器级测试；高风险确认缺少结构化 diff | `ui/web/chat-tab.js`、`ui/web/api.js` |
| R10 | P2 | 文档漂移；G4 仍是契约级闭环，不是产品级验收 | `docs/runtime/control-plane.md`、`docs/history/architecture-review.md` |

### R1 HTTP 管理面

事实：

- 未配置 `AGENT_API_TOKEN` 时，只检查 `req.socket.remoteAddress` 是否 loopback。
- CORS 把请求的 `Origin` 原样写回 `Access-Control-Allow-Origin`，包括任意外部 Origin。
- `OPTIONS` 预检在鉴权之前直接返回 204。
- 没有校验 `Host`，因此 DNS rebinding 可以把外部页面伪装成 loopback 访问。
- 配置 token 后，任何持有 token 的调用方都被注入
  `{kind:"ui", id:"local-http", scopes:["*"]}`，不是 scoped actor。

影响：

- 浏览器 Private Network Access 可能挡住一部分跨源请求，但服务端不能把安全依赖在浏览器
  策略上；DNS rebinding、本地非浏览器客户端和未来放宽 PNA 的浏览器都不受这套假设保护。
- 一旦请求到达，就能调用 87 条管理命令，包括改 Profile、写权限、派 Task、改模型配置。
- token 泄漏等于完整 owner 泄漏，没有最小权限、按 token 审计或吊销粒度。

建议：

1. 管理面使用**每进程随机 secret**，由 host 注入 UI，不写死、不从磁盘长期复用。
2. 校验 `Origin` 与 `Host` 白名单；预检也必须走同一套校验。
3. token 从“一个布尔门禁”升级为 actor 映射：`tokenId → kind/scopes/session/profile`。
4. 即使 loopback，也要求 secret；loopback 只作为绑定地址，不作为授权依据。
5. 远程入口未完成 scoped token 前，不暴露 `0.0.0.0` 的管理面。

验收：

- 外部 `Origin` 的预检和 POST 都被拒绝。
- 非白名单 `Host` 被拒绝。
- 无 token 的 loopback 请求被拒绝，或只允许一个明确的本地 bootstrap 通道。
- token 只能访问其 scopes 覆盖的命令，越权在 handler 前失败。

### R2 终端 WebSocket

事实：

- `attachTerminalWebSocket` 的 `upgrade` 只解析 `sessionId`、`terminalId`、`cols`、`rows`。
- 没有 token、Origin、Host 或一次性票据校验。
- HTTP 层配置 `AGENT_API_TOKEN` 不影响这条 WebSocket。
- `terminalId` 形如 `term_<时间戳 base36>_<序号>`，可枚举；`sessionId` 也常是数字。
- 云端部署文档把终端通道标注为“默认关闭”，但 `core/index.js` 的代码默认是开启，
  需要显式 `AGENT_TERMINAL_PANEL=0` 才移除工具和面板。

影响：

- 只要终端已存在且端口可达，连接方就能读取屏幕、发送按键、接管 shell。
- 端口绑定 `0.0.0.0` 时是远程命令执行面；只绑 loopback 时仍有跨站 WebSocket 劫持
  （CSWSH）和本机恶意页面风险。
- 这是当前最具体、最可直接利用的高风险入口，优先级高于任何目录重构。

建议：

1. WebSocket 升级前校验一次性 ticket；ticket 由已鉴权的 HTTP 接口签发，绑定
   `sessionId + terminalId`，短 TTL、单次消费。
2. 校验 `Origin` 与 `Host`；不接受任意来源的 upgrade。
3. 非本地部署默认 `AGENT_TERMINAL_PANEL=0`；需要面板时显式开启并配合 ticket。
4. 终端所有权切换和输入来源写入审计/日志，至少记录 attach 的 actor 与 ticket id。

验收：

- 无 ticket 的 upgrade 返回 401/403。
- 错误 Origin、错误 Host、过期 ticket、重复 ticket 都被拒绝。
- ticket 只能用于签发时绑定的 session/terminal。
- 关闭终端面板时，`/terminal` 升级直接不可用。

### R3 actor 默认 fail-open

`normalizeActor(actor)` 在 `actor == null` 时直接返回 `UI_ACTOR`，即
`{kind:"ui", scopes:["*"]}`。HTTP 与 IPC 都显式注入 actor 时没问题，但任何内部代码
调用 `core.rpc.handle()` 时漏传 actor，就自动升为 owner。这是一个“忘记即升权”的默认值。

建议：

- `normalizeActor` 对缺失 actor 直接抛错。
- IPC transport 显式传入 `local-ui` actor；HTTP 传入按 token 解析后的 actor。
- 内部系统调用使用显式 `system` actor 和最小 scopes，不再复用 UI owner。
- 为 `rpc.handle` 增加契约测试：缺 actor 必须失败。

### R4 策略可被 handler 覆盖

`RpcRegistry.define` 当前使用：

- `confirmation: descriptor.confirmation || policy.confirmation`
- `scopes: descriptor.scopes || policy.scopes`
- `expose: descriptor.expose || policy.expose`

这意味着 handler 只要写 `confirmation:"none"` 或 `scopes:[]`，就能覆盖策略表。strict
模式只保证命令在 `COMMAND_POLICIES` 里有条目，不保证条目不可被改写。当前 handler 没有
这么写，但这是一个潜在后门。

建议：

- 策略字段只从 `policyFor(name)` 取；descriptor 不允许覆盖。
- 如果确有命令需要不同策略，改策略表，不在 handler 里写。
- 增加启动期检查：descriptor 中的 `scopes/confirmation/expose/audit` 与策略不一致时
  直接失败。

### R5 `exec.agent` 与工具权限面

事实：

- `tool-execute/run.js` 的 `makeExec` 对每个工具都放入 `agent: fullExec.agent`。
- Agent 实例上直接挂着 `store`、`model`、`config`、`context`、`tools`、`skills`、
  `interactions`、`subagents`、`shared` 等服务。
- 68 个工具全部拿到这个 `agent`；其中 15 个 `requires` 为空，也照样拿到。
- 因此一个工具即使没有声明任何权限，仍可绕过控制面直接调用 `agent.store.run()` 或
  其他服务。`requires` 目前是装配约定，不是强制边界。

`docs/agents/capabilities.md` 一边说“空数组工具拿到空权限表，没有服务句柄”，一边又
承认 `exec.agent` 是逃生口；代码以后者为准。静态 15 条规则只能证明没有 `import core/`，
证明不了运行时不访问 `exec.agent.store`。

建议：

1. 把 `exec.agent` 缩成只读的会话上下文：`{ sessionId, kind, profileId, agentName,
   todos? }`，不暴露 `shared` 与服务对象。
2. 需要按会话读写状态的工具走窄 grant，例如 `session.context` 或
   `session.todo`，由 `core/capabilities.js` 提供 facade。
3. 分阶段迁移：先移除 `shared` 和 `store/model/config`，再处理 goal/todo/terminal
   这类真正需要会话状态的工具。
4. 增加“空 `requires` 工具无法访问服务”的契约测试；不是只测工具能跑。

### R6 远程与 reauth

事实：

- 87 条命令中，44 条对 agent 暴露；`remote` 只有 3 条只读命令
  （`control.catalog/describe/history`）。
- HTTP 只有单 token，且 token 直接映射 UI `*`，没有 scoped remote actor。
- `config.permissions.*.upsert` 的 `reauth` 当前等同 explicit challenge + 用户批准；
  没有独立 reauth 凭证。
- UI 的兜底确认是 `window.confirm` 加 JSON，没有 before/after diff；高风险命令的
  确认体验仍偏“看参数”，不是“看变更”。

建议：

- 如果远程控制不是近期目标，明确把远程入口标为未开放，不在公网暴露管理面。
- 如果要做远程，先设计 `tokenId → actor kind/scopes` 的映射、吊销、审计和 rate limit，
  再开放写命令。
- `reauth` 要么实现独立凭证校验，要么在策略和 UI 文案中改回 `explicit`，不要保留
  误导性的语义。
- 高风险确认用 `dryRun` 生成结构化 diff/preview，而不是只显示 JSON。

### R7 单写者存储没有被强制

事实：

- `store.js` 用 `SELECT MAX(id)+1` 分配 integer 主键。
- 串行化依赖进程内 `_writeChain`。
- `launcher.js`、`acp-server.js`、`a2a-server.js` 都调用 `createCore()`，默认打开
  同一个 `./data/store.db`。
- `docs/ops/cloud-deployment.md` 明确写“一个 core 实例”，但代码没有锁或租约；
  `docs/runtime/acp.md` 也承认 ACP 与 Electron 不能共享同一 store 的写锁假设。

影响：

- 单进程单 host 没问题；同时跑两个 core 入口就是两个进程各自串行、彼此抢 id，
  `_writeChain` 完全不起作用。
- 这是数据一致性问题，不是性能问题；一旦发生，排查成本高。

建议：

1. 启动时获取 `data/store.lock` 进程锁/租约；已有活锁时拒绝启动并给出明确错误。
2. 或者强制单 host 架构：ACP/A2A 作为远程 adapter 连同一个 host，不再各自
   `createCore`。
3. 主键分配改用数据库序列/自增 + 事务，至少不要依赖 `MAX(id)+1` 的进程内互斥。
4. 增加并发写测试：两个 store 实例同一路径、并发创建父子 turn，必须不抢 id。

### R8 schema 迁移

`store.js` 的注释说明当前是开发期 schema：`CREATE IF NOT EXISTS`，没有 migration
ledger，schema 变更意味着编辑 DDL 并从新库开始。个人开发期可以接受；但如果这个 store
要长期保存会话和审计，需要迁移或导出/导入路径。

建议：

- 至少增加 schema version 与启动期兼容检查；不兼容时拒绝启动，而不是静默建新表。
- 对 `control_audit` 这类 append-only 表，迁移策略要保留历史，不要重建。

### R9 UI 与确认体验

- `ui/web/chat-tab.js` 1005 行，仍是 UI 最大单文件；浏览器级 UI 测试基本没有，
  现有测试主要检查视图数量和契约。
- `control-ui.js` 已经动态渲染 catalog，但现有业务表单还没有全部由 catalog 生成。
- `api.js` 的兜底确认是 `window.confirm`，没有结构化 diff；对高风险命令不够。

建议：

- 按职责拆 `chat-tab`：消息渲染、审批/问题卡、计划审阅、会话恢复分开；不是为了
  目录好看，而是为了让每块有独立测试。
- 增加浏览器级 smoke：控制面目录加载、确认拒绝、确认执行、审计可见。
- 高风险命令默认先 `dryRun`，展示 redacted before/after，再确认。

### R10 文档漂移与 G4 边界

- `docs/runtime/control-plane.md` 最后仍写“全量 `npm run verify` 尚未跑完”，实际
  当前是 748/745/3/0。
- `docs/history/architecture-review.md` 仍是 347/508、12 rules、685 tests 的旧基线；
  它是历史快照，不应直接改写，但需要新日期的评审记录。
- `arch.md` 写“工具只经权限标签装配”，与 `exec.agent` 的现实冲突；`capabilities.md`
  的“空 requires 没有服务句柄”也过度声明。
- G4 契约测试覆盖建 Profile、绑通道、改模型、写权限、建定时、派 Task、读 Task、
  读报告；但报告读取用的是测试构造的 store 行，不是实际 worker 生成，真实 UI/worker
  全链路仍未验收。

建议：

- 保留旧 `architecture-review.md` 作为历史快照，新增本次评审，不覆盖。
- 修正 `docs/runtime/control-plane.md` 的 verify 状态。
- 在 `arch.md` / `capabilities.md` 明确写“`exec.agent` 仍是逃生口”，直到它被移除。
- G4 文档区分“契约级通过”和“产品级验收”，不要把前者写成后者。

## 5 建议的实施顺序

### 阶段 1：传输层（P0，先做）

1. HTTP：每进程 secret、Origin/Host 白名单、预检鉴权、token→scoped actor。
2. 终端 WS：一次性 ticket、Origin/Host 校验、session/terminal 绑定、默认关闭非本地面板。
3. 补测试：跨源 POST/预检、非白名单 Host、无 token loopback、无 ticket WS、ticket 重放。

验收：外部网页、DNS rebinding、无 ticket WebSocket 都不能拿到管理命令或 shell。

### 阶段 2：actor 与策略（P1）

1. `normalizeActor` 缺失即抛错；IPC/HTTP/内部系统各自显式 actor。
2. `RpcRegistry.define` 拒绝覆盖 policy 字段。
3. 增加“缺 actor 失败”“handler 覆盖策略失败”的契约测试。

验收：任何管理命令在 handler 前都必须有明确 actor 和完整 scope；没有默认 owner。

### 阶段 3：工具权限面（P1，分阶段）

1. 先把 `exec.agent` 缩成只读会话上下文，移除 `shared`、`store`、`model`、`config`。
2. 给 goal/todo/terminal 等真正需要会话状态的工具补窄 grant。
3. 增加空 `requires` 工具访问服务失败的测试。

验收：`requires` 从“建议”变成“能证明的最小权限”；静态规则与运行时测试同时覆盖。

### 阶段 4：存储与部署（P1/P2，部署前）

1. 加进程锁/租约，或强制单 host。
2. 主键分配改为数据库序列/自增 + 事务。
3. 加 schema version 与迁移/兼容检查；长期数据先做导出/恢复演练。

验收：两个 core 入口不会同时写同一 store；schema 变更不会静默丢历史。

### 阶段 5：UI 与文档（P2，持续）

1. 拆 `chat-tab` 的职责边界，补浏览器 smoke。
2. 高风险确认走 `dryRun` + 结构化 diff。
3. 更新 control-plane 文档状态，新增本次评审索引，保留旧历史快照。

## 6 不建议做的事

- 不要为了“更架构”继续拆 core 目录；当前 20 条跨域边已全部经 `index.js`，问题不在目录。
- 不要一次性迁移 68 个工具的 `requires`；先收 `exec.agent`，再逐组迁移。
- 不要在传输层未加固前开放 `0.0.0.0` 管理面或远程写命令。
- 不要把 G4 契约测试通过写成“真实 UI/worker 闭环已验收”。
- 不要直接改写 `docs/history/architecture-review.md` 的旧基线；新增 dated review。

## 7 一句话判断

这套架构可以继续长，不需要推倒重来；但“15 条规则 clean”只证明静态依赖干净，
不证明运行时授权闭合。当前最该补的是**传输认证、actor fail-closed、工具权限面和
单写者约束**，不是目录。
