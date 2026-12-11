# distributed-dev

## 1 范围：两个“分布式”不要混

本文只回答一件事：**同一个仓库如何被多个 agent / 多人 / 多条分支并行开发，以及并行前必须冻结什么。**

它不回答 **M8 distributed-agents**（跨主机部署、对等发现、网络化协作的 agent 运行时）。后者是产品架构，见 [`roadmap.md`](../../ledger/roadmap.md) 的 M8；本文是开发协作方式，不是运行时拓扑。

前提没有变：这是开发期项目，数据库和旧会话可以丢，不为了“兼容旧数据”引入迁移框架。但**开发可以并行，不等于共享契约可以各自改**。

## 2 现在的项目：哪些能并行，哪些还不能

### 2.1 已经具备并行条件的区域

| 区域 | 发现/注册方式 | 并行结论 |
| --- | --- | --- |
| `tools/<pack>/<tool>/` | `registry.json` + `entry`，由 `core/tools/registry.js` 两级扫描 | 新工具挂到已有包或新建包；同名槽位多 provider 时按 `provider` / `priority` / `defaultProvider` 选一个 |
| `core/loops/nodes/<id>/` | `registry.json`（`id/next/type/entry`） | 新节点目录独立；改 `next` 会碰链路，属于集成写区 |
| `core/loops/builtins/<id>/` | 同上，`type:"builtin"`，不进默认链 | 目录独立；是否挂载由 Profile 的 `loops.json` 决定，不改代码默认 |
| `channels/<type>/` | 导出符合 `channels/contract.js` 的对象，由 `channels/registry.js` 发现 | 新渠道独立；改 `manager` 生命周期不算独立 |
| `proxies/<type>/` | 导出符合 `proxies/contract.js` 的对象，由 accounts 层发现 | 新 proxy 独立 |
| `core/rpc/handlers/<domain>.js` | 默认导出 `define<Domain>Commands(rpc)`，由 `core/rpc/index.js` 扫描 | 新域只加一个文件，不改中心代码 |
| `lib/<module>/` | 纯模块，由使用方 import | 模块内独立，跨模块 import 要先看依赖规则 |
| `docs/<area>/` | 目录即导航 | 只要不碰 `docs/path/` 的共享索引，可独立写 |
| `apps/mobile/`（规划） | 独立 Flutter 工程 | 与 server 代码天然隔离；依赖 RPC 契约 |

### 2.2 仍然会冲突的中心文件

| 共享点 | 当前形态 | 冲突形态 |
| --- | --- | --- |
| `core/index.js` | 显式 import + 手工 `new`，已有 foundation / extension 登记区块 | 跨区块调整构造顺序仍要集成 owner；新服务只追加 |
| `core/storage/schema/index.js` | facade + 按域片段；约 32 张表；没有 `migrations/` | 新域在 index 追加一组；表/列改动仍由 storage 单写者合 |
| `proxies/lark/actions.js` | 57 行 facade + `actions/<domain>.js` 七个域 + 共享 helper | 每个域的动作和 helper 可独立改；只有新增域才动 facade |
| `channels/manager.js` | 生命周期与 pipeline 装配；准入策略在 `channels/inbound/admission.js` | 策略可独立测试；manager 只编排 |
| `lib/agent-profile/` | 45 行 facade + normalize / view / snapshot / settings 模块 | Profile 字段、子档派生、snapshot 规则分文件 |
| `ui/web/features.js` + 各功能页自身文件 | 注册表声明视图/title/script/init/boot；缺少的 script 由 `app.js` 按注册顺序加载；页面文件自注册 mount/header，`App.registerView` 合并 | 新视图加文件 + 注册项，不改 `app.js` 装配顺序；左栏按钮仍在 `index.html` |
| `package.json` / `pnpm-lock.yaml` | 依赖与脚本 | 各任务各加各的依赖 |
| `docs/path/features/<domain>.json` | 按域拆的能力清单源文件；`feature_list.json` 由 `npm run features` 生成 | 各域只改自己的文件；聚合索引由脚本重建 |
| `ledger/roadmap.md` | 里程碑与主线顺序 | 各任务各改各的里程碑 |

结论：**不能因为这个仓库有不少 registry 就直接开 8–10 路。** 先做 §6 的 Wave 0，把共享写区压到可合并的量级。

## 3 并行模型：契约层串行，域层并行，集成层串行

```text
契约层（1 个负责人，串行）
  ↓ 冻结 Profile / module / event / storage / RPC
域层（4–6 路并行）
  ↓ 每个任务只写自己的 path set
集成层（1 个负责人，串行）
  ↓ 组合、合并、verify、smoke
```

- **契约层**：只做“大家都要遵守的接口和边界”，不写业务功能。
- **域层**：每个域一个 owner；域内可以再拆子任务，但子任务不跨域写共享文件。
- **集成层**：组合根、共享登记行、依赖升级、最终验收，集中在一处完成。

并行度来自“域数”，不是“分支数”。六个分支都改 `core/index.js`，仍然是串行。

## 4 所有权与写区

操作版以 [`owners.md`](owners.md) 为准；本节保留总体分工。每个任务仍要在 `tasks/` 里写更窄的 path set。

| 域 | 路径 | 负责内容 | 可并行的子写区 |
| --- | --- | --- | --- |
| entry / composition | `launcher.js`、`core/index.js`、`package.json` | 启动顺序、服务装配、依赖 | 无（串行） |
| profile | `lib/agent-profile/`、`agents/` 模板、`assets/agents/` | Profile 解析、子档派生、snapshot、配置模板 | `agents/<id>/` 模板、Profile 文档 |
| runtime | `core/agent.js`、`core/loops/`、`core/context/`、`core/model/`、`core/subagent-runtime.js`、`core/snapshots/` | 轮次生命周期、loop、上下文、子代理 | `nodes/<id>/`、`builtins/<id>/` |
| tools | `tools/`、`core/tools/`、`core/skills/`、`core/mcp/`、`core/lsp/`、`core/browser/` | 工具契约、执行器、技能、MCP、LSP、浏览器 | `tools/<pack>/<tool>/` 每工具目录独立，包目录聚合同能力工具 |
| storage | `core/storage/`、`docs/foundation/storage/` | DDL、存储 API、回放、索引 | 单写者；多人时先拆 schema 片段 |
| channels | `channels/` | 插槽契约、入站 pipeline、驱动 | `channels/<type>/`、`channels/inbound/<module>.js` |
| proxies / accounts | `proxies/`、`accounts/` | 凭据、动作表、错误分类 | `proxies/<type>/`；`actions/<domain>.js`（拆分后） |
| collaboration | `core/team/`、`core/workflow/`、`core/flow/`、`core/jobs/`、`core/schedule/` | 团队、工作流、流图、作业、定时 | 每个子服务独立，改 `core/index.js` 需集成 |
| protocols | `core/a2a/`、`core/acp/`、`lib/acp-bridge/`、`a2a-server.js`、`acp-server.js`、`acp-bridge.js` | A2A / ACP 适配 | 各自目录 |
| ui | `ui/web/`、`ui/electron/` | 渲染与 RPC 客户端 | `ui/web/<feature>-*`；中心文件串行 |
| mobile | `apps/mobile/`（规划） | Flutter Android 控制面 | 整个工程独立；只消费 RPC |
| ops / docs | `scripts/`、`docs/` | 图扫描、验证、部署、文档 | 各脚本、各文档枝干 |

规则：

1. 一个域一个 owner（人或 agent），owner 对本域契约和最终验收负责。
2. 域内子任务可以并行，但每个子任务仍要申领 path set。
3. 跨域改动不由发起方直接改共享文件；发起方写“集成请求”，由对应 owner 合。
4. `agents/`、`user/` 是本地运行配置，不是源码；任何 patch 都不能夹带。

## 5 契约

### C0 Profile 与会话快照

- 统一 resolver 是 `lib/agent-profile/index.js`；主档、bot、子档都归一到同一个 canonical profile。
- canonical 字段至少覆盖：`id / source / parentId / identity / persona / instructions / provider / model / effort / toolsMode / toolNames / loops / prompt / translate / autonomy`。
- 子档从直接父档派生：继承 identity / persona / instructions / model / tools；默认 `hooks = none`、`translate.enabled = false`、`autonomy = autonomous`。
- 会话首次解析后冻结 snapshot；重启、唤醒、续跑从 snapshot 恢复，不重新读当前文件。
- 权限、fs-policy、bash-policy 是 host 级权威，不塞进 Profile；Profile 只能收窄工具白名单，不能扩大 host 的 allow。
- 新增 Profile 字段必须同一个 patch 覆盖：resolver、snapshot、chat options、UI、测试。禁止业务代码直接读 `agents/*.json`。

### C1 模块注册

- **tool**：`registry.json` 必填 `name`、`description`、`parameters`；`mode` 为 `read / write / both`，`group` 决定 UI 分类；`entry` 缺省为 `run.js`。同名槽位只注册一个 provider，新增 provider 必须声明 `provider`、`priority` 或 `defaultProvider`。
- **node**：`id` 与目录一致，`next` 必须指向已存在节点或终止标记；`hooks` 只声明槽位，不写实现。
- **channel / proxy**：必须通过 `contract.js` 的形状断言；新增驱动自带契约测试和示例配置。
- **RPC**：每个域一个 `handlers/<domain>.js`，默认导出 `define<Domain>Commands(rpc)`；`core/rpc/index.js` 扫描目录自动加载，命令名使用 `域.动词`。
- 禁止模块内部 import 另一个模块的 `run.js`；跨模块协作走 core service 或 capabilities。

### C2 插槽契约

**channel**：

- 字段：`type`、`instanceId`、`capabilities`；函数：`start`、`project`、`stop`；鉴权：`headers`、`invalidate`；可选 `check()`。
- `capabilities` 必须真实：`eventMode ∈ {ws, webhook, reverse-ws, poll}`、`ackDeadlineMs` 为正有限数、`maxTextBytes`、`outboundQps`、`streaming`、`canPromptUser`、`canAttachFiles`。
- 没实现附件就不能写 `canAttachFiles:true`；能力位与实现的变更必须同一次提交。

**proxy**：

- 字段：`type`、`instanceId`、`scopes`；函数：`whoami`、`call`、`headers`、`invalidate`。
- proxy 没有入站，不得声明事件回调或长连接；需要入站的能力属于 channel。

### C3 事件与结果

| 契约 | 形状 | 约束 |
| --- | --- | --- |
| 入站消息 | `{ eventId, conversationKey, messages, instanceId, type }` | `eventId` 稳定，重投同值；`conversationKey` 非空 |
| turn 事件 | `token` / `done` / `error` / `turn-end` | 投影器只认已登记类型；新增类型同时改 producer、projector、测试 |
| 错误分类 | `retryable / auth / platform / content` | 抛错前先 `classifyError` |
| 工具结果 | `normalizeResult` 三态 | 工具只返回数据或抛错，不自行拼自然语言前缀 |
| RPC 命令 | `{ name, params, streaming, handler }` | 传输层不认识领域命令名；流式命令显式 `streaming:true` |

新增事件或错误 reason 的流程：先登记契约 → 再加枚举 → 再接投影/UI。生产者先上、消费者后补，会丢事件。

### C4 超时与重试预算

超时值集中在预算/配置里，模块不各自硬编码。当前已知的预算：

| 场景 | 预算 | 语义 |
| --- | --- | --- |
| 飞书 ack | 3s，由 `capabilities.ackDeadlineMs` 声明 | 超时即重投，处理必须异步入队 |
| 翻译输入 | 20s，失败重试 1 次后降级原文 | 降级不阻断 turn |
| 翻译输出 | 30s，失败保留原文 | 不重试，不阻塞已生成答案 |
| 卡片节流 | 250ms | 低于该频率的变更合并成一次 patch |
| 模型请求 | 以 provider / 用户配置为准 | 归 `retryable` 时由 loop 决定是否续 |

重试纪律：只重试 `retryable`；`auth` 只允许“失效 → 重新取一次”；`platform` / `content` 不重试，转成用户可见错误。

### C5 存储：开发期单写者，生产前再迁移

这是本文件相对早期方案最重要的修正。

- 当前 DDL 已拆为 `core/storage/schema/<domain>.js` 片段，`core/storage/schema.js` 只做 facade，`schema/index.js` 固定拼接顺序；仍没有 `migrations/`。开发期数据库可删，**不为了不存在的旧数据引入迁移框架**。
- storage 仍是**单写者域**：同一时间只允许一个任务改表、列、索引和存储 API；其他域提交 schema 请求，不直接改片段。
- 新域追加一个片段，并在 `schema/index.js` 末尾追加一组；表顺序、外键依赖由 storage owner 审。
- 表语义、列语义、`ON DELETE` 变化必须和 `docs/foundation/storage/schema.md` 同一个 patch。
- 不承诺旧库兼容；需要保留的数据由 storage owner 单独导出，不走并行分支。
- 到 M7.5 服务化/容器化、需要可升级部署时，再引入带编号的迁移文件；届时迁移号按域分配，Storage owner 统一执行。

### C6 命名与 ID

| 对象 | 规范 | 示例 |
| --- | --- | --- |
| tool 名 | 小写下划线，动词优先 | `web_fetch`、`todo_write` |
| loop node id | 小写短横线 | `assemble-input`、`model-call` |
| builtin node | `builtin.<name>` | `builtin.translate-input` |
| RPC 命令 | `域.动词` | `chat.send`、`loops.upsert` |
| proxy 动作 | `域.动词` | `doc.read`、`calendar.delete` |
| 实例 id | 全仓唯一，出现在配置与日志 | `wing-bot`、`me-oauth` |
| 事件 type | 点分，命名空间在前 | `token`、`compaction:done` |

命名冲突在契约评审阶段解决；合并阶段不接受改名，改名会同时打断所有并行分支。

### C7 文档

- 每个模块一份 `docs/<area>/<module>.md`，固定六节：**职责 / 契约 / 数据 / 失败 / 验证 / 边界**。
- 决策进 `docs/adr/NNNN-<slug>.md`：**背景 / 选项 / 决定 / 后果**，只增不改；被推翻时新开一条并标注 supersedes。
- 文档不复述代码：调用链写“谁在什么条件下调谁”，不粘贴函数体。
- 文档树遵守 `docs/README.md`：目录即导航，枝干 README 只写范围。

### C8 交付与合并

- **分支**：`feat/<domain>/<slug>`，从当前 integration SHA 切出；一个任务一个主题。
- **本地并行**：多个 agent 在同一台机器上用 `git worktree`，不要共用同一工作树。
- **跨机交付**：优先远端分支 + PR；环境无法 push 时用 patch：

```bash
git format-patch -1 --stdout > <task>.patch
```

- patch / PR 必须满足：单一主题；不夹带 `user/`、`agents/` 本地配置、数据库、日志；无格式化噪音；提交信息 `<域>: <一句话>`。
- 每个任务交付三件：代码、变更说明（改了什么/没改什么/风险/回滚）、验证原文。
- 合并由集成 owner 按顺序执行；每合一个跑一次验证，不攒一批再合。

## 6 Wave 0：先把仓库变成“可并行”

**Wave 0 未完成之前，最多开 2 路，而且只做不碰共享文件的任务。**

| # | 前置任务 | 写区 | 状态 | 完成判据 |
| --- | --- | --- | --- | --- |
| 0.1 | `core/index.js` 登记区块 + RPC 自动发现 | 组合根 | 已落地 | 新命令只加文件；新服务只在区块尾部追加 |
| 0.2 | storage 单写者规则 + schema 片段 | `core/storage/` | 已落地 | 表/列改动只有一个入口；`schema.md` 同步 |
| 0.3 | 拆 `proxies/lark/actions.js` 为 `actions/<domain>.js` + 合并表 | `proxies/lark/` | 已落地 | 原公开动作名不变；每个域可独立改 |
| 0.4 | 把 channel 入站策略从 `manager.js` 下沉 | `channels/inbound/`、`channels/manager.js` | 已落地 | manager 只编排；策略模块可独立测试 |
| 0.5 | 建验证套件 | `scripts/verify/`、`package.json` | 已落地 | tests / graph / registry / patch / secret 一键跑 |
| 0.6 | 冻结 Profile 与移动端 RPC 契约 | `docs/`、契约测试 | 待做 | Flutter 只依赖已登记命令；Profile 新字段有 snapshot 测试 |
| 0.7 | OWNERS / 任务模板 | `docs/path/` | 已落地 | `owners.md`、`tasks/TEMPLATE.md`；`process-check` 校验 lane 与字段 |
| 0.8 | `feature_list.json` 按域拆 + UI feature 注册表 | `docs/path/features/`、`ui/web/features.js` | 已落地 | 69 条等价；新视图加文件+注册项，不改 `app.js` 装配顺序；`npm run verify` 校验两者 |
| 0.9 | CI / PR 门禁 | `.github/workflows/verify.yml` | 已落地 | PR 与 main push 跑同一条 `pnpm run verify` |

0.5 的验证套件至少包括：

- `registry-check`：tool `name` 唯一且等于目录；node `next` 指向存在节点；channel/proxy 示例 `instanceId` 唯一。
- `secret-check`：`user/` 与真实密钥不进入 patch。
- `patch-check`：`git diff --check`，拒绝 `user/`、`data/`、`log/`。
- `features-check`：`docs/path/feature_list.json` 必须与 `docs/path/features/*.json` 生成结果一致。
- `ui-feature-check`：注册表里的视图都有左栏入口，init/boot hook 都有实现，且 `features.js` 在 `app.js` 之前加载。
- 现有 `npm test` + `npm run graph` 作为底座。

## 7 Wave 1：4–6 路并行

每个 lane 只写自己的 path set；跨 lane 的共享改动走集成请求。

| Lane | 可写区 | 依赖 | 典型任务 |
| --- | --- | --- | --- |
| A profile / runtime | `lib/agent-profile/`、`core/agent.js`、`core/subagent-runtime.js`、Profile 文档 | C0、0.1、0.6 | 权限收窄进 snapshot；子档派生边界；UI 暴露完整 Profile 字段 |
| B tools / skills | `tools/<pack>/<new>/`、`core/tools/`、`core/skills/`、`core/mcp/` | C1、0.5 | 新工具包；工具白名单；技能策略；MCP 重连 |
| C channels | `channels/<type>/`、`channels/inbound/<module>.js` | C2、C3、0.4 | 入站白名单/限速；投影器；会话绑定策略；新渠道 |
| D proxies | `proxies/<type>/`、`proxies/lark/actions/<domain>.js` | C2、0.3 | 动作域补齐；OAuth 刷新；错误分类 |
| E ui / mobile | `ui/web/<feature>-*`、`apps/mobile/` | C3、C8、0.6 | 会话/轨迹面板；Flutter RC0 骨架；多服务器地址簿 |
| F collaboration / protocols | `core/team/`、`core/workflow/`、`core/flow/`、`core/jobs/`、`core/schedule/`、`core/a2a/`、`core/acp/`、`lib/acp-bridge/` | C1、C3、C5 | 团队任务板；工作流节点；A2A 任务恢复；ACP 适配 |
| G docs / ops | `docs/<area>/`、`scripts/` | C7 | 模块文档；doctor；部署脚本 |

约束：

- A / B / C / D / E / F 同时最多 6 路；G 可随时并行，但只能写 `docs/path/features/<domain>.json`，`feature_list.json` 由 `npm run features` 重建。
- 每条 lane 的第一个任务优先做“新目录 + 不改中心文件”，把集成风险留给第二个任务。
- UI 和 mobile 依赖 server 契约时，先合 server，再合 client；不要在同一 patch 里同时改两端。

## 8 汇合流程

1. **申领**：复制 `tasks/TEMPLATE.md`，写 path set、依赖的契约编号、共享文件集成请求、验收方式。
2. **开发**：从 integration SHA 切 worktree；只改 path set；共享文件写集成请求。
3. **自验**：`npm run verify`；开发中间态用 `npm run verify:fast`。任务包记录结果。
4. **交付**：分支/PR 或 patch + 变更说明 + 验证原文。
5. **集成**：按“Wave 0 基础设施 → 契约 → 域功能 → UI/mobile → 文档”的顺序合；每合一个跑一次验证。
6. **回归**：合完跑一次真机 smoke（起一条 channel，发一条消息看卡片；起一次 RPC，跑一轮 chat）。
7. **回滚**：`git revert <merge>`；如果涉及 schema 且数据已写入，由 storage owner 恢复备份，不在业务分支上删表。

**登记行只在区块尾部追加**，例如：

```js
// --- rpc registrations ---
defineChatCommands(rpc);
defineConfigCommands(rpc);
// new domain appends here
```

**任务模板**：用 [`tasks/TEMPLATE.md`](tasks/TEMPLATE.md)，不再在本文维护第二份字段列表。任务包必须写 path set、契约、验收、回滚和 explicit non-goals。

## 9 验证门禁

合并前必须全绿：

```bash
npm run verify     # tests + graph + registry + features + ui features + process + patch + secret
npm run verify:fast # 无测试，只跑静态契约
git diff --check
```

PR 与 main push 由 `.github/workflows/verify.yml` 跑同一条 `pnpm run verify`；本地通过不等于可以跳过 CI。`main` 的保护规则应要求这个 check 通过后再合。

补充规则：

- 架构规则只准加，不准放宽；放宽必须走 ADR，由集成 owner 合。
- 注册冲突打回作者改名，不在集成阶段就地改。
- `user/`、`data/`、`log/`、本地 `agents/` 配置不进 patch。
- 真机 smoke 失败时先回滚，不在 integration 分支上边修边合。

## 10 不并行的边界

以下事项即使看起来独立，也不拆并行：

1. **`core/index.js` 的组合顺序**：服务之间有构造依赖，顺序错会启动失败。
2. **schema 语义变更**：改字段含义不是加表，必须单点完成 + 数据校验。
3. **事件契约变更**：producer 与 consumer 必须同一个 patch，否则中间窗口丢事件。
4. **Profile snapshot 字段变更**：resolver、snapshot、恢复路径、UI 必须同一批。
5. **capabilities 与实现的对账**：能力位置 true 只能在实现落地的那次提交做。
6. **依赖升级**：`package.json` 与 lock 单点负责，避免每人升一个包。
7. **RPC 命令改名/删字段**：会同时打断 UI、Flutter、外部 ACP/A2A 客户端，必须走兼容期。
8. **架构规则放宽**：只准加规则，放宽必须 ADR。

## 11 试点：三条不重叠的支线

先用三个写区完全不重叠、且都能独立验收的任务验证并行机制：

| 试点 | 写区 | 冲突面 | 验收 |
| --- | --- | --- | --- |
| P1 新工具包 | `tools/<pack>/<new>/` | 无 | registry 可加载；工具测试通过；不改 `core/index.js` |
| P2 channel 策略模块 | `channels/inbound/<module>.js` | 只碰 manager 的一个挂载点 | 策略单测；非目标消息零 turn |
| P3 Flutter RC0 骨架 | `apps/mobile/` | 无（新目录） | 用 mock RPC 跑通会话列表/消息流/发送；不写 server |

三条都合并成功、验证全绿，才把 Wave 1 铺到 4–6 路。任何一条需要改三个以上共享文件，说明契约还没冻结，退回 Wave 0。

## 12 并行可行性改造清单

本节是“为了让仓库更适合并行开发，先改什么”的落地清单；优先级按冲突收益/改造成本排序。

| 优先级 | 改造 | 解决的冲突 | 状态 | 验收 |
| --- | --- | --- | --- | --- |
| P0 | `scripts/verify/` 验证套件 | 并行分支缺少统一门禁 | 已落地 | `npm run verify` 能跑测试、图规则、registry、patch 卫生、secret 检查 |
| P0 | RPC handler 自动发现 | 每个命令域都要改 `core/rpc/index.js` | 已落地 | 新增 `handlers/<domain>.js` 不改中心文件；命令注册完整 |
| P0 | `core/index.js` 登记区块 | 新服务插入 import/构造互相踩 | 已落地 | 新服务只在区块尾部追加；启动顺序不变 |
| P0 | `schema.js` 按域拆片段 | 32 张表挤在一个 DDL 数组 | 已落地 | 表/索引顺序不变；空库可开；域内可独立改 |
| P1 | 拆 `proxies/lark/actions.js` | 约 2300 行单文件，Lark 域无法并行 | 已落地 | 动作名/scope/risk/shape 不变；测试全绿 |
| P1 | 抽 `channels/inbound` 准入策略 | manager 同时管生命周期、pipeline、策略 | 已落地 | manager 只编排；策略可独立测试 |
| P1 | 拆 `lib/agent-profile` | 580 行 resolver 是 Profile 改动单点 | 已落地 | canonical 输出与 snapshot 行为不变 |
| P2 | `feature_list.json` 按域拆 | 69 条状态行人工维护，互相覆盖 | 已落地 | `docs/path/features/*.json` 为源；`feature_list.json` 生成，69 条等价；`features-check` 防漂移 |
| P2 | UI feature 注册表 | `app.js` 手工 init 列表 + `index.html` 脚本列表 | 已落地 | `features.js` 声明视图/script/init/boot；缺失脚本自动按序加载；新视图加文件+注册项，不改装配顺序 |
| P3 | 所有权与任务包 | 没有 OWNERS / 任务模板，path set 靠口头约定 | 已落地 | `owners.md` 定义 lane 与共享单写区；`tasks/TEMPLATE.md` 定义任务包；`process-check` 校验 |
| P3 | CI / PR 门禁 | 只有本地 verify，没有 PR 检查 | 已落地 | `.github/workflows/verify.yml` 在 PR / main push 跑 `pnpm run verify` |
| P3 | 契约状态表 | C0–C8 状态散落在长文，lane 开工前没有检查点 | 已落地 | `contracts.md` 标 frozen/partial；`process-check` 校验 C0–C8 与测试路径 |

执行顺序：

1. P0 四项已落地，可以安全开 3–4 路。
2. P1 三项已落地；Lark、channel、Profile 三条域 lane 已独立。
3. P2 已落地：`feature_list.json` 由域文件生成，UI 装配由 `ui/web/features.js` 声明；后续只在对应域开始并行时扩域文件/注册项。

所有改造按“行为不变”执行：先补/跑测试，再改结构，再跑测试；不夹带新功能。

## 13 结论

这个项目已经具备“按域并行”的基础：工具、loop 节点、channel、proxy、RPC handler 都有目录级边界；能力清单已按域拆源文件，UI 装配已改为注册表。但它还不是“随便拆都能合”的仓库：组合根、RPC 登记、schema、lark 动作表和 channel manager 仍是单写区。

所以正确的顺序不是“先开很多分支”，而是：

1. 先做 Wave 0，把共享写区变成登记行/单写者；
2. 冻结 Profile、事件、RPC、storage 四类契约；
3. 再开 4–6 条域 lane；
4. 集成 owner 按顺序合，每合一个跑验证；
5. M7.6 remote-control 作为第一条跨端试点：server 先冻结 RPC，Flutter 只在 `apps/mobile/` 里消费。

上面的 1–3 现在有了配套：lane/路径见 `owners.md`，任务包见 `tasks/`，契约状态见 `contracts.md`，PR 门禁见 `.github/workflows/verify.yml`。不要在没有任务包的情况下开 lane。

这样“分布式开发”才是可合并的并行，而不是把冲突推迟到集成日。
