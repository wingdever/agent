# 架构评审（2026-11-29）

> 范围：全仓库分层、组合根、状态归属、单文件职责、测试与文档门禁。
> 性质：现状评审与改造路线，不是新的架构规范。规范仍以根目录 `arch.md` 为准。
>
> 本轮只做只读勘察与验证复核，未提交 Git。基线：graph `347 nodes / 508 edges`、
> `[arch] clean: 12 rules`；测试 `685 / 682 pass / 3 skipped / 0 fail`；
> registry `{tools:62,nodes:11,builtins:3,channels:4,proxies:3}`。

## 1 结论

这个项目已经过了“补架构”的阶段。外层依赖方向、工具插槽、RPC 发现和验证套件都已经成立，
当前主要矛盾是**架构声明与运行时实现之间的落差**：

- 文档写的是能力标签 + 按工具裁剪 `exec`，代码给的是整包服务对象。
- 文档写的是 core 子域只经 `index.js`，规则只检查层间依赖。
- 文档写的是 host 拥有 core 生命周期，实际关闭逻辑散落在 `launcher.js`。
- 存储 schema 已按域拆开，但存储访问层仍是一个 1472 行的单体。

因此不建议继续拆目录、加层级或引入 DI 容器。优先把已有承诺变成可执行契约，再处理真正的单体。

## 2 现状证据

### 2.1 健康面

| 指标 | 当前值 | 判断 |
|---|---|---|
| 文件依赖图 | 347 nodes / 508 edges | 规模可控，0 unresolved |
| 静态循环 | 0 个强连通分量 | 无循环依赖 |
| 架构规则 | 12 条，全绿 | 层间边界有效 |
| core 跨子域边 | 22 条，13 条经 `index.js`，9 条走内部文件 | 耦合低于预期，但规则未覆盖 |
| `core/index.js` | 230 行 | 组合根没有膨胀 |
| 工具结构 | 17 包 / 62 工具，0 顶层散落 | 二级目录改造有效 |
| 测试 | 685 用例，3 skipped | 主体覆盖充分 |

结论：骨架健康。不要推翻重来，也不要为了“更架构”把现有工厂函数换成容器。

### 2.2 关键落差

#### F1 能力面（P0）

文档依据：

- `arch.md` §1.2、§2.4；
- `docs/agents/capabilities.md` §3–§5。

文档声称：

- 服务导出 `capabilities()`，返回 `<domain>.<verb>` 标签；
- 工具在 `registry.json` 声明 `requires`；
- 装配节点按 `requires` 裁剪 `exec.capabilities`；
- 工具只经 `exec.capabilities[tag]` 访问业务能力。

代码事实：

- `tools/**/registry.json` 中 `requires` 数量为 0；
- `core` 中没有服务导出 `capabilities()`；
- `core/capabilities.js` 只包装 `proxies` 和 `channels`，不是通用能力表；
- `core/loops/nodes/tool-execute/run.js` 的 `makeExec()` 把
  `store`、`agent`、`jobs`、`team`、`schedule`、`browser`、`lsp`、`a2a`、
  `goals`、`context`、子代理委派闭包整体放进 `exec`；
- 62 个工具中，只有 channel 控制与 lark 薄壳真正使用 `exec.capabilities`；
  `job`、`team`、`schedule`、`goal`、`terminal` 等直接拿服务对象。

影响：

1. 无法做工具级最小权限；任何工具都能拿 `exec.store` / `exec.agent`。
2. G2 的外部 C 端扣点 agent 接入后，没有按工具 scope 计量、限额、阻断的承载点。
3. 测试无法证明某个工具只用了它声明的能力。
4. 文档与代码不一致，会让后续开发者按错误模型扩展。

改造原则：分阶段落地，不一次性迁移 62 个工具。

- Phase 1：建立标签目录、`requires` 解析、严格 `exec` 的形状；先迁 goal 三件套。
- Phase 2：迁 `delegation.*`、`interaction.*`、`background.job`、`schedule.*`、`team.*`。
- Phase 3：迁剩下的 `terminal`、`browser`、`lsp`、`a2a`、`workflow`、`store.query`。
- 每阶段都必须保留旧工具的兼容路径，直到该阶段工具全部迁移。
- 最终删除 `exec.store`、`exec.jobs` 这类直连服务字段。

验收：

- `registry-check` 校验 `requires` 的数组形状与标签格式；
- 加载器校验未知标签；
- 严格模式下，工具拿不到未声明的服务字段；
- 新增测试覆盖“缺少能力时返回错误而不是崩溃”。

#### F2 存储单体（P0/P1）

`core/storage/store.js`：

- 1472 行；
- 160 个方法；
- 131 个 `run(op)` 分派项；
- 同时承载 workspace、session、turn、step、message、call、compaction、
  token anchor、tool result prune、jobs、team、schedule、a2a、flow、providers、
  models、tools、skills。

这不是 schema 没拆。`core/storage/schema/` 已经按域拆好了；问题是**访问层仍是一个仓库**。

具体信号：

- `_projectMessages`、`_checkpointNode` 在 store 内消费 `compaction`，把消息投影这种领域逻辑放进了持久层。
- 主键用 `SELECT MAX(id)+1` 再插入，靠进程内 `_writeChain` 串行化；明确不支持多进程，
  但项目已有 desktop + channel daemon 共享 store 的部署形态。
- 只对 `sessions` 的四个列做了 try/catch `ALTER TABLE`，没有 migration 版本表。
- `arch.md` 说“持久化走事件溯源”，实际大部分是 CRUD 表加少数 append-only 面；
  概念需要二选一，否则新模块会按错误模型写。

改造方向：

1. `core/storage/db.js`：连接、事务、ID 分配、migration runner。
2. `core/storage/repositories/{conversation,jobs,schedule,team,goal,a2a,flow}.js`：
   每个聚合拥有自己的表、行映射和领域方法。
3. `Store` 只保留连接与事务；`store.run` 变成由 repository 注册表生成的兼容适配层，
   不再手写 131 项。
4. 第一阶段先迁 `jobs / team / schedule / goal / a2a / flow`；
   `sessions / messages / turns` 最后迁。
5. 开发期不引入 `schema_migrations`：DDL 即当前结构，改结构直接重建空库；
   主键改成数据库序列或原子计数器。
6. 把 `_projectMessages` 移到 `context` 或 `compaction` 的投影模块。

这是全项目最大的一块。不要和能力面改造同一批提交，否则变更集不可 review。

#### F3 生命周期归属（P0/P1）

`createCore` 启动 `jobs.init()`、`schedule.init()`，但关闭逻辑在 `launcher.js`：

- 已处理 `browser.stop()`、`lsp.disposeAll()`、`mcp.close()`、`store.close()`；
- 未调用 `terminals.disposeAll()`、`jobs.disposeAll()`、`workflow.disposeAll()`、
  `schedule.dispose()`；
- `core` 没有 `dispose()` 契约；新增服务必须记得改 `launcher.js`。

影响：

- PTY、子进程、定时器、后台 job 可能在退出时没有确定性收尾；
- 无法写“重启后恢复”的集成测试；
- 新增服务时容易漏清理。

改造方向：

- 新增 `core/lifecycle.js`：服务声明 `start()` / `dispose()`，按依赖顺序注册；
- `createCore` 返回 `core.dispose()`，内部 LIFO 关闭；
- `launcher` 只负责“先写快照，再 `await core.dispose()`”；
- `verify` 检查导出 `dispose()` 的服务必须注册；
- 把 `agent.setCore()`、`setSubagents()`、`setJobs()`、`setTerminals()`
  收成一次显式 `wire()` 或构造期注入，减少“对象已建但服务未接上”的中间态。

#### F4 Turn 语义重复（P1）

当前有三套：

- `core/loops/node-graph.js`：默认引擎；
- `core/loops/linear.js`：590 行，冻结对照基线（Step 5 已删除）；
- `core/bare-chat.js`：当时为独立模式，镜像 linear 的终止、翻译、日志契约（Step 5 已并入 NodeGraph bare profile）。

影响：

- 每次改 turn 行为，可能要在三处同步；
- 文档大量引用 `linear.js:273`、`store.js:460` 这类会漂移的行号。

改造方向：

- 用一组 turn 契约测试固定消息序列、事件流、终止原因；
- 把 `linear` 移到 `test/legacy/` 或明确标成 test-only；
- `bare-chat` 若只是 `persist=false` 的 node-graph，做成模式而不是第二套循环；
- 翻译、终止判定、`[turn]` 日志抽成共享函数。

#### F5 规则只覆盖层间（P1/P2）

12 条规则全部是层级规则。`arch.md` §1.2 明确写了“core 子域只调用对方 `index.js`”，
但没有对应的可执行规则。

实际存在 9 条跨子域内部引用，例如：

- `core/rpc/handlers/agents.js -> core/loops/registry.js`
- `core/rpc/handlers/catalog.js -> core/loops/loops-config.js`
- `core/model/index.js -> core/network/http/client.js`
- `core/loops/nodes/tool-execute/run.js -> core/tools/executor.js`

改造方向：

- 加 `core-domain-public-api` 规则：禁止直接 import 其他子域内部文件，只允许
  `core/<other>/index.js`，并要求每个顶层子域有 `index.js`；
- 加 `core-root-public-api`：根级共享模块访问子域也必须走入口；
- 加 `core-runtime-boundary`：禁止 core 内部反向 import 组合根，禁止子域 import
  运行时模块；
- 不保留 allowlist，直接把 9 条既有引用提升为入口导出；
- 清空 allowlist 后，把 `cycles` 从 `warn` 提升为 `error`
  （`store/compaction` 的合法互锁单独 allowlist）。

#### F6 测试与文档（P2）

- 3 个 skipped 全是真实 `mcp-server-memory` 依赖；默认 verify 不覆盖 MCP 重连/发现。
- UI 约 9.4k 行，`ui/web/chat-tab.js` 1005 行，没有 UI 自动化测试。
- 文档行号引用会漂移；能力面声明未实现。

改造方向：

- repo 内放 fake MCP server，做协议级 contract test；真实外部依赖放 integration suite；
- `verify` 输出 skip 预算，新增 skip 要显式 allowlist；
- UI 至少抽出纯状态/reducer 做单测；
- 文档引用改为“文件 + 符号/函数名”，能力面状态由测试或 check 反证。

## 3 执行顺序

按依赖和安全排序，不按“文件大小”排序。

### Step 1：能力面第一阶段（本轮开始）

- 新增能力目录与 `createToolCapabilities()`；
- `registry.json` 解析 `requires`；
- `tool-execute` 对声明了 `requires` 的工具构造严格 `exec`；
- 先迁 `goal` 三件套（`create_goal` / `get_goal` / `update_goal`）；
- 保留旧工具的全量 `exec` 路径，避免一次性破坏 62 个工具；
- 加 `requires` 形状检查与单测。

验收：

- goal 三件套不再读 `exec.goals`，只读 `exec.capabilities["goal.manage"]`；
- 未声明 `requires` 的工具行为不变；
- `npm run verify` 全绿；
- `docs/agents/capabilities.md` 标出“Phase 1 已实现范围”。

### Step 2：生命周期契约

- 新增 `core/lifecycle.js`；
- `createCore` 返回 `core.dispose()`；
- `launcher` 改为统一关闭；
- 补“每个 dispose 服务已注册”的检查（`test/core/lifecycle.test.js` 静态扫描 `core/index.js`）。

### Step 3：core 内部结构规则（已完成）

- `scripts/graph/arch-check.js` 增加 `core-domain-public-api` 求值：不同 core 子域之间的边
  只能指向目标子域的 `index.js`；根级 `core/*.js` 不视为子域；每个顶层 core 目录必须有
  `index.js`。
- `arch-rules.json` 的 `coreDomains.allow` 为空，没有基线豁免。
- 用子域入口补齐 9 条既有内部引用：`tools`、`network`、`loops`、`context` 的 `index.js`
  分别导出执行器、HTTP 客户端、节点发现/配置、workspace 解析；RPC 与循环改为走入口。
- 增加 `core-root-public-api`：根级 `core/*.js` 访问子域只能走 `<domain>/index.js`，
  组合根 `core/index.js` 例外。
- 增加 `core-runtime-boundary`：core 内部不得 import `core/index.js`；
  除运行时模块之间互相依赖外，子域与根级共享模块不得 import
  `agent / bare-chat / subagent-runtime`。
- 新增 `core/storage/index.js` 与 `core/transports/index.js`；把 `cleanMessage` 从
  `core/context/messages.js` 提到根级 `core/message-shape.js`，避免根级模块为了一个纯函数
  反向依赖子域内部。
- 新增 `test/graph/arch-check.test.js` 覆盖同域、公共入口、内部引用、allowlist、根级入口
  与运行时边界。

### Step 4：存储 repository 化第一阶段（已完成）

- 已迁 `jobs / team / schedule / a2a / flow` 到 `core/storage/repositories/`；
  `goal` 的 `goal_changes` 已由 `core/goal/store.js` 自持，符合 repository 判据。
- 保留 `store.run` 兼容层，旧 op 名内部转发到 `store.repos.<domain>`。
- 开发期不兼容旧库：DDL 即当前结构，不引入迁移账本；改结构直接重建空库。
- `sessions / messages / turns` 留到最后。

### Step 5：Turn 语义收口

- 契约测试；
- `linear` 归档或 test-only；
- `bare-chat` 合并为 node-graph 模式。

### Step 6：测试与文档

- fake MCP contract test；
- UI reducer 测试；
- 文档符号引用。

## 4 非目标

- 不新增第三级工具目录；
- 不引入 DI 容器或新框架；
- 不因为行数拆 `core/browser/index.js`、`core/schedule/time.js`；
  两者目前是内聚职责；
- 不在同一批提交里同时改能力面、存储、生命周期；
- 不在本轮执行 Git commit / push。

## 5 单文件判断

不是所有大文件都要拆：

| 文件 | 行数 | 判断 |
|---|---:|---|
| `core/storage/store.js` | 1472 | 真单体，按聚合拆 repository |
| `core/subagent-runtime.js` | 810 | 混合 spawn / 生命周期 / settlement / profile / tree，等生命周期契约后再拆 |
| `core/browser/index.js` | 685 | 浏览器进程、context、快照内聚，暂不拆 |
| `core/schedule/time.js` | 666 | 纯日历算法，内聚，暂不拆 |
| `core/goal/driver.js` | 592 | 目标续轮状态机，内聚 |
| `core/loops/linear.js` | 590 | 冻结基线，按 F4 处理 |
| `lib/terminals/index.js` | 1472 | 终端子系统；不违反依赖规则，但削弱 lib 的叶子语义，终端继续演进时再拆 |
| `ui/web/chat-tab.js` | 1005 | UI 状态与渲染混合，按 UI 测试需求再拆 |

## 6 成功判据

Step 1 完成后应能回答：

- 一个工具声明了什么能力？
- 运行时实际拿到了什么能力？
- 缺少能力时是返回错误还是崩溃？
- 新增工具是否还需要改 `tool-execute`？

如果这四个问题仍答不上来，能力面就还没有真正落地。

## 7 实施记录

### 2026-11-29 Step 1：能力面第一阶段

已完成：

- `core/tools/registry.js` 解析并校验 `requires`；非法标签使该工具不加载，避免静默回退到全量 `exec`。
- `core/capabilities.js` 新增 `createToolCapabilities()`，当前实现 `goal.manage` 与 `plan.mode` 适配器。
- `core/loops/nodes/tool-execute/run.js` 对声明 `requires` 的工具构造严格 `exec`：
  仅含 `cwd / signal / sessionId / callId / toolName / tool / agent / deferContext / capabilities`，
  不再注入 `store / jobs / team / schedule / browser / lsp / a2a` 等服务句柄。
- `goal` 三件套改为只读 `exec.capabilities["goal.manage"]`。
- `scripts/verify/registry-check.js` 校验 `requires` 的数组形状、标签格式与重复项。
- 修复 node-graph 的 `services` 漏传 `core.capabilities`：默认引擎下
  channel/lark 薄壳此前拿不到账号能力面。
- 新增测试：
  - `test/core/tools/capabilities.test.js`
  - `test/core/node-graph-context.test.js`
  - 更新 `test/core/goal/tools.test.js`
- 验证：`691 tests / 688 pass / 3 skipped / 0 fail`，`[arch] clean: 12 rules`。

尚未完成：

- `plan.mode` 适配器已存在但没有工具迁移；
- `delegation.* / interaction.* / background.job / schedule.* / team.* / terminal.* /
  browser.* / lsp.* / a2a.* / workflow.* / store.query` 仍是设计目标；
- 未声明 `requires` 的工具仍走旧的全量 `exec`；
- `exec.store` 尚未移除。

下一步：Step 2（生命周期契约），或先继续把 `delegation` / `interaction` 两组工具迁入能力面。

### 2026-11-29 Step 2：生命周期契约

已完成：

- 新增 `core/lifecycle.js`：按登记顺序保存 disposer，关闭时逆序执行；单个 disposer
  失败不阻断后续，最终汇总抛错；`dispose()` 幂等，关闭后拒绝新增。
- `core/index.js` 将进程级资源统一登记到 lifecycle：
  `store → mcp → jobs → terminals → lsp → workflow → browser → schedule`，
  因此逆序关闭为 `schedule → browser → workflow → jobs → terminals → lsp → mcp → store`。
- `core` 新增 `dispose()` 入口，launcher 不再逐个调用服务清理。
- `launcher.js` 的 `before-quit` 现在只负责：暂停快照、停止入站 channel 与监听器、
  关闭 HTTP transport、调用 `core.dispose()`。
- 新增 `test/core/lifecycle.test.js`：逆序执行、失败隔离、幂等与晚注册拒绝。

验证：`694 tests / 691 pass / 3 skipped / 0 fail`；graph `348 nodes / 510 edges`；
`[arch] clean: 12 rules`；registry `{tools:62,nodes:11,builtins:3,channels:4,proxies:3}`；
process `{contracts:9,tests:12,lanes:7,taskTemplate:"ok",ci:"ok"}`。

下一步：Step 3（core 子域公共 API 规则）。

边界说明：lifecycle 只接管进程级服务；turn 级取消仍由 `signal` 与各循环负责。
`server.close()` 在 `core.dispose()` 之前调用，先停止新请求再用服务清理，
避免关闭过程中仍有 HTTP 请求进入已注销的服务。

### 2026-11-29 Step 3：core 内部结构规则

已完成：

- `arch-check.js` 新增 `core-domain-public-api`：跨子域目标必须是 `<domain>/index.js`；
  每个顶层 core 目录必须存在 `index.js`。
- `core-root-public-api`：根级 `core/*.js` 访问子域只能走 `<domain>/index.js`；
  `core/index.js` 作为组合根例外。
- `core-runtime-boundary`：core 内部不得 import `core/index.js`；
  除运行时模块之间互相依赖外，子域与根级共享模块不得 import
  `agent / bare-chat / subagent-runtime`。
- `allow` 全部为空，没有豁免，直接补齐入口与共享模块：
  - `core/tools/index.js` 重导出执行器接口；
  - `core/network/index.js` 重导出 HTTP 客户端；
  - `core/loops/index.js` 重导出节点发现与 `loopsConfig`；
  - `core/context/index.js` 重导出 workspace 解析；
  - `core/storage/index.js` 与 `core/transports/index.js` 新建；
  - `cleanMessage` 从 `core/context/messages.js` 提到根级 `core/message-shape.js`；
  - `linear`、`tool-execute`、`model`、`model-request`、`translation`、`transport` 与
    `agents/catalog/storage/terminal` 的 RPC handler 改为从子域入口导入。
- 新增 `test/graph/arch-check.test.js`：同域、跨域入口、根级模块、运行时边界与 allowlist。

验证：`702 tests / 699 pass / 3 skipped / 0 fail`；graph `358 nodes / 525 edges`；
`[arch] clean: 15 rules`；registry `{tools:62,nodes:11,builtins:3,channels:4,proxies:3}`；
process `{contracts:9,tests:12,lanes:7,taskTemplate:"ok",ci:"ok"}`。

下一步：Step 4（存储 repository 化第一阶段）。

边界说明：`core-domain-public-api` 覆盖子域之间与“每个子域必须有入口”；
`core-root-public-api` 覆盖根级共享模块；`core-runtime-boundary` 覆盖组合根与运行时模块。
`no-static-cycles` 仍为 warn，未在本步提升为 error。

### 2026-11-29 Step 4：存储 repository 化第一阶段

已完成：

- 新增 `core/storage/repositories/`：`jobs`、`team`、`schedule`、`a2a`、`flow`
  各自拥有表访问、行映射与 CAS 语义；`store.repos` 是注入点。
- `store.js` 从 1472 行降到 984 行；`job/team/schedule/a2a/flow` 的
  `run(op)` 分支不再指向 Store 上的同名方法，而是转发到 repository。
- `store.run` 兼容层保留，旧 op 名与返回形状不变；调用方无需改。
- `goal` 的 `goal_changes` 由 `core/goal/store.js` 自持，已符合 repository 判据，
  本步不重复搬迁。
- 新增 `core/storage/codec.js`，统一 `utcTimestamp` 与 `parseJson`，Store 与 repository
  共用同一套时间/JSON 解码。
- 开发期不兼容旧库：`SCHEMA_STATEMENTS` 即当前结构，启动时直接执行；
  不保留 `schema_migrations`、`ALTER TABLE` 或双写回填。改表结构时直接改 DDL，
  删除旧 `data/store.db` 后从空库重建。
- 新增 `test/core/storage/repositories.test.js`：job op 走 repository 且行形状不变；
  空库直接具备完整 profile 列。
- 文档：`docs/foundation/storage/repositories.md` 记录域边界、兼容层与开发期 schema 策略。

验证（Step 4 完成时基线）：`699 tests / 696 pass / 3 skipped / 0 fail`；graph `356 nodes / 522 edges`；
`[arch] clean: 13 rules`；registry `{tools:62,nodes:11,builtins:3,channels:4,proxies:3}`；
process `{contracts:9,tests:12,lanes:7,taskTemplate:"ok",ci:"ok"}`。加入 core 内部规则后的
当前基线见 Step 3 验证行。

下一步：Step 5（Turn 语义收口）。

边界说明：本步只迁域表，不迁会话树。`sessions / messages / turns` 仍在 `store.js`；
`_projectMessages`、`_checkpointNode`、`_hist` 等 surface 逻辑也留在 Store，等 Step 5
把 `linear / node-graph / bare-chat` 的终止语义收口后再动。
`store._serial` 仍是进程内写链，不支持多进程并发写；迁移到数据库序列或独立写服务
不在本阶段。

### 2026-11-29 Step 5：Turn 语义收口（NodeGraph-only）

已完成：

- `node-graph` 成为唯一生产引擎；`core/loops/index.js` 的 `listEngineNames()`
  固定返回 `["node-graph"]`，`getLoop()` 对任何非生产名称告警并回落到
  `node-graph`。
- `bare` 不再是独立引擎：`core/bare-chat.js` 与 `runBareChat` 已删除，
  `AgentRuntime.chat({ mode: "bare" })` 直接进入 `NodeGraphEngine`，用
  `ctx.bare` 作为 profile 标记。
- bare profile 的副作用面统一收在六个节点：
  - `turn-start`：不建 turn 行、不占 activeSession、不重置 todo/plan、不选工具；
    `request.selected=[]`、permissions/fsPolicy 为空。
  - `assemble-system`：每轮强制重新装配，`skills=[]`、`tools=[]`，不发
    `system-prompt`，不生成 catalog 消息。
  - `pre-step`：跳过 plan 退出、todo 记录、压力压缩、claim 与 `nextStep`。
  - `model-call`：`persist=false`，不建 step / message / token anchor；忽略 pause。
  - `tool-execute`：直接跳过，模型返回的 tool_call 不执行。
  - `decide-next`：有 tool_calls 也直接按终态 `done`，不进入下一 step。
- hook 面：bare 只挂 `builtin.translate-input` 与
  `builtin.translate-output`，不继承 persisted 的任何其它 hook。
- 对外契约：bare 与 persisted 共用 `[turn]` 日志、`done` / `turn-end` 事件、
  输入/输出翻译；bare 不再发 `system-prompt` / `step-start` / `inbox`。
- `linear.js` 已删除；`getLoop()` 对任何非生产名称告警并回落 `node-graph`。
  `AGENT_LOOP_ENGINE` 不再是选择开关，`launcher.js` 固定 `node-graph`，
  `catalog.currentEngine` 直接取 `DEFAULT_ENGINE`；`catalog.translateEnabledInLinear`
  改名为 `translateEnabled`。
- 架构规则与图数据同步：`coreRuntime.runtimeModules` 移除
  `core/bare-chat.js`；`arch.md` 同步；`ui/web/graph-data.json` 重新生成。
- 文档同步：`docs/runtime/agent-mode.md`、`docs/runtime/behavior.md`、
  `docs/runtime/node-graph.md`、`README.md`、`spec.md`、
  `docs/path/feature_list.json`、`docs/path/features/core-runtime.json`。

验证：`708 tests / 705 pass / 3 skipped / 0 fail`；graph `356 nodes / 507 edges`
（`import:429, dynamic:78, unresolved:0`）；`[arch] clean: 15 rules`；
registry `{tools:62,nodes:11,builtins:3,channels:4,proxies:3}`；
features `69 features in 6 domains`；
process `{contracts:9,tests:12,lanes:7,taskTemplate:"ok",ci:"ok"}`。

新增测试：`test/core/bare-profile.test.js`（6 个）覆盖 bare 单请求/无持久化、
stray tool_call 不执行、`AgentRuntime.chat` 路由、linear 退出生产选择、
翻译 hook 开/关与模型失败的 failed `turn-end`；targeted 回归
`loops-node-kinds` / `turn-pause` / `rpc/loops` 合共 14 个通过。

边界与未决：

- bare 的翻译路径已用 stub 覆盖正常流程；真实翻译服务对
  `ctx.session.id === null` 的传参仍需在集成环境确认。
- bare 的截断、空响应、翻译失败、取消等异常终态尚未逐一覆盖
  （模型失败已覆盖 failed `turn-end`）。

下一步：Step 6（会话树 repository 化：`sessions / turns / messages` 与
`store` 的历史投影 surface 分离）。

### 2026-11-29 Step 4b：会话树 repository 化

- 新增 `core/storage/repositories/conversation.js`，接管 `sessions / session_forks /
  turns / steps / messages / calls / contents` 与 `_projectMessages` /
  `_ownSurfaceNodes` / `_checkpointNode` / `_hist` / `getSurface` /
  `getSessionHistory` / `getTrajectory`。
- `store.js` 从 984 行降到 582 行，只保留同名 facade 与 `OPS` 转发；会话树 SQL、
  行映射和级联删除不再位于 Store。
- compaction、tool-result prune、token anchor、subagent 关联仍由 Store 持有，
  下一轮可继续迁出；`store.run` 旧 op 名保持不变。
- 新增 `test/core/storage/repositories.test.js` 会话树用例：turn/step/message/call
  round-trip、surface 的 tool_call 配对、trajectory，以及硬删会话的级联清理。

验证：`709 tests / 706 pass / 3 skipped / 0 fail`；graph `357 nodes / 508 edges`
（`import:430, dynamic:78, unresolved:0`）；`[arch] clean: 15 rules`。

### 2026-11-29 Step 4c：剩余存储域迁出

- 新增 `workspace`、`compaction`、`context`、`subagent` 四个 repository：
  - `workspace`：workspaces 与会话级联；
  - `compaction`：compactions、per-session seq 分配器；
  - `context`：tool-result prunes、token anchors；
  - `subagent`：委派行与 prompt/settle 关联。
- conversation 的跨域清理改为调用 repository：硬删会话走
  `compaction.deleteForSession` / `subagent.deleteForSession`，删消息走
  `subagent.deleteForMessage`，`addMessage` 的 surface seq 走
  `compaction.nextSessionSeq`。
- `store.js` 从 582 行降到 420 行，只剩连接/primitives、旧注册表与 facade；
  `OPS` 全部转发到 repository。
- 新增 repository 测试覆盖 compaction start/succeed/active、token anchor、
  tool-result prune、subagent 委派与 prompt/settle 关联。

验证：`710 tests / 707 pass / 3 skipped / 0 fail`；graph `361 nodes / 512 edges`
（`import:434, dynamic:78, unresolved:0`）；`[arch] clean: 15 rules`。

### 2026-11-29 Step 4d：存储最后一段收口

- 新增 `registry` repository，接管 `tools / skills / tool_skills` 的 CRUD 与关联。
- 删除已废弃的 `provider.* / model.*` Store 方法与 OPS；`providers` / `models`
  表从 DDL 移除。供应者与模型只由 `user/providers.json` 承载。
- `OPS` 从 `store.js` 移到 `core/storage/repositories/op-map.js`，Store 只保留
  `run()`、连接、schema 与底层原语。
- `store.js` 从 420 行降到 221 行；除原语外不再持有业务表 SQL。
- 新增 registry repository 测试：tool/skill 创建、link、双向查询、删除工具时
  清理关联。

验证：`711 tests / 708 pass / 3 skipped / 0 fail`；graph `363 nodes / 514 edges`
（`import:436, dynamic:78, unresolved:0`）；`[arch] clean: 15 rules`。

### 2026-11-29 Step 5：工具权限面全量迁移

- 62 个注册工具全部改为严格 `exec`：只保留基础执行字段，服务入口按
  `registry.json` 的 `requires` 装配。
- `core/capabilities.js` 的 `TOOL_GRANT_ADAPTERS` 扩到 23 个标签，覆盖
  delegation、workflow、background job、terminal、team、schedule、browser、
  lsp、a2a、interaction、code.run，以及 `slot.proxy` / `slot.channel`。
- `exec.capabilities` 不再向普通工具直接暴露 proxy/channel 槽位；槽位访问
  也改为显式标签。
- `tool-execute` 去掉“未声明 `requires` 回退完整 `exec`”的分支；空数组工具
  同样只拿基础字段。
- 新增 `test/helpers/grants.js`，工具测试通过同一套适配器构造 exec，不再
  手写服务句柄。

验证：`711 tests / 708 pass / 3 skipped / 0 fail`。

### 2026-11-29 Step 6：Router Worker 四个缺口

- Report 结算按 Assignment 幂等：`core/storage/repositories/router.js` 先查已有
  Report，再写 Assignment/Task；`router_reports` 增加唯一索引。`onReport`
  只有在落库成功后才标记 `reported`。
- SSE 帧处理失败不再被吞掉：`bridge-client` 让 `onFrame` 抛错回到订阅循环，
  router 从最后确认的 `seq` 重连并重放 Report。
- `router.workers` 不再下发 `bridgeToken`；token 只经主进程的 `workerById()` 读取。
- Router 三张工作表的 SQL 全部移入 `repositories/router.js`，经
  `store.run("router.*")` 调用。
- bridge 侧的 `report-server` / `acp-client` / `chat-session` 从 `core/router`
  移到 `lib/worker-service`，`core/router` 只保留 router 侧 runtime、page
  service 与 bridge client。

### 2026-11-29 Step 7：跨机部署与 cwd 归属

- 网桥监听地址支持 `127.0.0.1` 与 `0.0.0.0`，由 `--host` 或 worker 配置的
  `host` 决定；`0.0.0.0` 只解决监听，router 侧仍需通过可达的 `endpoint`
  连接。
- `cwd` 从裸字符串改为 `{ path, machine }`：`host` 表示路径属于 router/Cur
  主机，router 按自己的默认目录解析成绝对路径；`remote` 表示路径属于
  worker/网桥主机，router 原样透传，由网桥按自己的进程目录解析。
- `router_tasks` 的 `cwd` 列拆为 `cwd_path` 与 `cwd_machine`，Task 历史保留
  路径归属，不再依赖调用方的进程目录。
- worker 与网桥仍同机；跨机边界只有 Cur/router ↔ 网桥的 HTTP/SSE。
- 后来 Step 8 移除了 report MCP，worker 与网桥之间只剩 ACP。

### 2026-11-29 Step 8：网桥不注入 MCP，只回收最终输出

- 删除 `lib/worker-service/report-server.js` 与 `lib/worker-driver/instructions.js`：
  网桥不再在 ACP `session/new` 挂 MCP server，也不在 prompt 前缀要求 worker
  调用 `router_report`。
- `lib/worker-service/acp-client.js` 只做 ACP client：`initialize`、`newSession`、
  `prompt`，收集 `agent_message_chunk` 的最终 assistant 文本；不再把 progress
  投影成 Assignment 帧。
- 新增 `lib/worker-driver/final-report.js`：按 ACP `stopReason` 与最终文本生成
  Report。正常结束且有文本为 `ready`，空文本为 `blocked`，取消/错误为
  `failed`，token/turn 限制为 `blocked`。
- 网桥不再生成 Assignment token，也不再维护 loopback report server；CodeBuddy
  的工具表、MCP 配置和账号环境保持原样。SSE 仍回传每个 Assignment 的 Report，
  供 Router 结算与 UI 验收。
- 直接对话同样不挂 MCP，只保留 ACP `sessionUpdate` 到 chat 帧的投影。

### 2026-11-29 Step 9：Task 级持续 ACP 会话

- 新增 `lib/worker-service/acp-session.js`：一个长驻 ACP handle 负责
  `initialize`、可选 `loadSession` 恢复、`newSession`、多轮 `prompt`、`cancel`
  `close`；`sessionId` 与 `cwd` 在 handle 生命周期内固定。
- 网桥 `POST /assignments` 接受可选 `sessionKey`，按 key 在进程内复用
  session；同一 key 的 prompt 串行执行。缺省 key 为
  `assignment:<assignmentId>`，仍按 one-shot 语义在完成后关闭。
- Router 用 `task:<taskId>` 作为 sessionKey。`router_dispatch` 创建 Task 与
  第一条 Assignment；`router_continue` 在同一 Task 下追加 Assignment；
  `router_close` / `router.task_close` 才把 Task 置为 `ended`。
- Report 只结束 Assignment，不再自动结束 Task。Report 携带
  `acpSessionId`，Router 写入 `router_assignments.acp_session_id`，可在 UI
  和后续 continuation 中看到实际会话。
- 网桥新增 `acp_session_id`、`session_key` 与 `/health` 的 `sessions` 计数；
  idle/max session 清扫默认 30 分钟、上限 8 个。
- Router 续派携带上一轮 `acp_session_id` 作为 `resumeSessionId`；网桥没有
  热 session 时尝试 `loadSession`，失败则新建并在 Report 标记
  `sessionReplaced`。
- `router_close` 调网桥 `DELETE /task-sessions/<sessionKey>` 释放 Task
  会话，避免只改数据库而留下 CodeBuddy 子进程。
- prompt 超时或传输失败会把 ACP handle 标记为 unhealthy 并关闭，下一次
  continuation 自动新建会话；不沿用状态不确定的 session。
- 网桥报告历史增加 `resumed` / `session_replaced`，SSE 重放也保留这两个
  事实。`router.tasks` 附带每个 Task 的 Assignment 时间线，UI 展开可看到
  每一轮报告与会话 id。
- 验证边界：fake ACP 已覆盖同 session 多轮、`session/load` 恢复、prompt
  故障后 unhealthy；真实 CodeBuddy 仍卡在登录，真实模型回合与真实
  `session/load` 尚未验证。
