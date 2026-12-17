# roadmap

主线：满足个人使用的 agent 助手，采用 DSH 的模型通信格式，并兼容其插件生态。
支线：学习harness开发以及作为求职作品，各子系统做到完整自洽、设计可讲清楚即可。
里程：minimal → tool → workflow → role → auto → team → colony → serviceization → remote-control → distributed → users → eval → robustness

## principles & collaboration rules

- **铁律**：功能集只增不删 —— 只能增添功能、调整整体结构关系，不能删减和覆盖原有功能语义。
- **流程**：每个里程碑启动前、每个条目落盘前，先与用户讨论达成一致再动手。
- **优先级标准**：实用 > 架构自洽 > 学习价值。
- **设计哲学：默认+扩展点** —— 默认是我们自己的轻量模型；外部标准（cordis）、高级需求（scope / 隔离域）、自我变更（self-evolution）都落在扩展点 / 适配层 / 权限项上，不进主体。

## main-line overview

```mermaid
flowchart LR
    subgraph M0["M0 baseline-infra（基础设施）"]
        direction TB
        m0a["拆 AgentCore"] --> m0b["拆 app.js"] --> m0c["切 pnpm"]
    end
    subgraph M1["M1 minimal-foundation（最小实现）"]
        direction TB
        m1a["session-save"]
        m1b["goal-auto-continue"]
    end
    subgraph M2["M2 standard-capability（可用标准）"]
        direction TB
        m2a["skill-system"]
        m2b["memory"]
        m2c["filesystem"]
        m2d["database"]
    end
    subgraph M3["M3 extension-interface（拓展接口）"]
        direction TB
        m3a["subagents"]
        m3b["shell"]
        m3c["websearch 可靠性"]
        m3d["mcp"]
        m3e["MCP 深化"]
        m3f["self-evolution"]
        m3g["schedule"]
        m3h["模块系统"]
        m3i["dsh-compat"]
        m3j["channels"]
        m3k["workflow"]
    end
    subgraph M4["M4 agent-role（专业角色）"]
        direction TB
        m4a["编码"]
        m4b["调研"]
        m4c["agent-dev"]
        m4d["代码评审"]
        m4e["科研"]
        m4f["求职助手"]
        m4g["理财助手"]
        m4h["逆向工程"]
    end
    subgraph M5["M5 autonomous-runtime（自治运行）"]
        direction TB
        m5a["约束与门控"]
        m5b["长程执行与回滚"]
        m5c["安全与失败模型"]
    end
    subgraph M6["M6 agent-team（协作团队）"]
        direction TB
        m6a["actor 运行时"]
        m6b["编排范式"]
        m6c["协作与通信协议"]
    end
    subgraph M7["M7 agent-colony（使命集群）"]
        direction TB
        m7a["colony 常驻运行时"]
        m7b["终极使命"]
        m7c["全层容器与编组"]
    end
    subgraph M75["M7.5 serviceization-deployment（服务化与部署）"]
        direction TB
        m75a["微服务框架"]
        m75b["容器化部署"]
    end
    subgraph M76["M7.6 remote-control（移动远程控制）"]
        direction TB
        m76k["Kotlin 本地客户端（先实现）"]
        m76a["Flutter Android 客户端"]
        m76b["配对 / 认证 / 多服务器"]
        m76c["会话 / 流式事件 / 审批"]
    end
    subgraph M8["M8 distributed-agents（群众合作）"]
        direction TB
        m8a["网络传输与寻址"]
        m8b["身份与信任"]
        m8c["网络化的对等通信"]
        m8d["去中心化编排与涌现协调"]
    end
    subgraph M9["M9 multi-user（服务大众）"]
        direction TB
        m9a["用户接入与隔离"]
        m9b["用户信息区"]
        m9c["代理信息区"]
    end
    subgraph M10["M10 eval（效用评测）"]
        direction TB
        m10a["评测与基准"]
        m10b["eval-driven 开发"]
    end
    subgraph M11["M11 robustness（健壮防护）"]
        direction TB
        m11a["sandbox（明确不做）"]
        m11b["注入防御完整形态"]
        m11c["容错与共识"]
        m11d["durability / MAST"]
        m11e["渐进部署"]
    end

    M0 --> M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> M75 --> M76 --> M8 --> M9 --> M10 --> M11
    m1a -.->|依赖| m3g
    m2a -.-> m3f
    m2b -.-> m3f
    m3d -.->|协议基础| m3h
    m3h -.-> m3i
    m0a -.->|接缝化前提| m3i
    m3a -.->|技术前站| m4a
    m4a -.->|交接协议| m6c
    m5a -.->|预算/门控复用| m5b
    m6a -.->|实现范式底座| m6b
    m6b -.->|编排范式基础| m7c
    m5a -.->|预算/熔断复用| m7a
    m6c -.->|协议基础| m8c
    m3h -.->|服务边界复用| m75a
    m75a -.->|部署单元| m75b
    m75b -.->|跨主机运行底座| m8a
    m75b -.->|部署形态与令牌入口| m76a
    m3j -.->|事件与 transport 复用| m76a
    m8d -.->|课题对照| m11c
    m7b -.->|使命按 user 隔离| m9a
    m9a -.->|scope 虚拟地址| m9c

    EP["增强包（不进主线，随需排期）：settings / net-track / interaction-ux / session-fork / edit-undo / trajectory-standard / computer-use·voice·browser；personal-pack：auto-translate"]
    GP["goal-pack（不进主线顺序）：G1 增量更新 / G2 外部 C 端扣点 agent 接入 / G3 Agent 自建配置 / G4 管理 Agent 自动操作"]
```

> 实线 = 主线里程碑顺序；虚线 = 跨里程碑依赖（与下文条目描述一致）。G1/G2/G3/G4 是独立目标，不插进 M0–M11 顺序，见 `goal-pack`。

## main line

### M0 baseline-infra (基础设施)

目的：提供安全的基础基线（技术债重构 + 工具链切换）。

#### AgentCore in `core/index.js`

流式与用量（`_stream` / `_emitUsage` → `core/model-call` 模块：`model-request.js` 发起请求 / `response-process.js` 响应读取 / `stream-render.js` 流式输出渲染）、压缩（`_runCompaction` / `_maybeCompactStep` / `_pruneToolResults` → `core/context/compaction-runner.js`）、引用解析（`core/user-input` 的 `prepareUserInput`）、token 锚点（`_recordTokenAnchor` → `core/context/token-anchor.js`）各自独立成模块。

#### `ui/web/app.js`

按域分文件 —— 会话 / 消息 / composer / 轨迹 / 弹层。

#### pnpm instead of npm

包管理器 npm → pnpm（`pnpm-lock.yaml` 替换 `package-lock.json`、脚本 npm → pnpm、corepack 启用 pnpm）；与 dsh-* 生态（pnpm workspace）对齐。
粗判据：测试全绿；每个文件单一职责；切 pnpm 后 `pnpm i && pnpm test` 全绿。

### M1 minimal-foundation (最小实现)

判据：关掉应用重开，会话和进行中的任务都活着。

#### session-save

重启后恢复会话 + 挂起状态（待审批 / 待回答 / user job）接续。事件溯源已存全量数据，缺的是恢复投影与在途交互的接续。设计见 `docs/runtime/session-recovery.md`。

#### goal-auto-continue

goal 驱动自动续轮（max_goal_rounds 上限，blocked/complete 终止，连续失败自动暂停防死循环，参照 Cline mistake limits / Goose Ralph Loop 完成判据）。goal CRUD 已就绪，缺驱动侧。

按 DSH 语义实现单会话的持久目标与自动续轮：状态与回放、goal 三件套工具及状态约束、人类控制面、续轮驱动器，以及它们依赖的轮次生命周期接口（`docs/agents/lifecycle.md`）。goal 只解决「一个目标在多个轮次里持续推进」，不为其它任务形态做预留。设计见 `docs/agents/goal.md`。

进阶形态 = ToT / LATS 完整形态：在单路径续轮之上做树搜索 / 多分支展开 + 评估 + 回溯 + LATS 反思闭环。

#### unattended-cycle

无人值守任务周期：一个目标在人类整段时间不干预的前提下被持续推进，直到完成、截止或人类中止；人类不在场是默认状态，介入是例外。周期要回答七件事（开轮者、目标与完成、计划、自愈、截止、介入与回顾、上下文与成本），方案按判据准入；设计见 `docs/agents/unattended.md`。

##### pusher-worker

候选方案之一：规划方派块、执行方逐块执行、规划方验收。开轮驱动、目标表示、计划载体、执行者都在实现前重新调查与选型，只列候选与判据；设计见 `docs/agents/pusher-worker.md`。

#### lifecycle-interface

轮次生命周期接口：实例的事件（`session:start` / `turn:start` / `turn:end` / `turn:cancelled` / `inbox:*`）与运行时的轮次来源登记（按优先级询问、人类优先、失败不静默）。这是让功能不再往 `chat()`、loop 节点和工具执行器里接线的底座，设计见 `docs/agents/lifecycle.md`。


### M2 standard-capability (可用标准)

判据：agent 能自主选用技能、能跨会话记住。

#### skill-system

技能加载 / 注入 / 选择（复用 `~/.agents/skills` 的技能格式）。深化能力清单：**发现与渐进披露**（先给技能名/摘要、按需展开全文，避免全量注入）、**调用与路由**、**评测 / 打包 / 可移植**（技能效果评测、打包分发、跨 host 可移植）。

#### memory

跨会话持久记忆。最小形态 = 结构化记忆文件（如 `user/memory/`）+ 注入 system prompt + 记忆写入工具（经审批）；进阶 = compaction 后反思沉淀。进阶形态一 = hybrid memory：vector + graph + KV 混合记忆后端，经 memory store（可切换模块 / 可引入新后端）承载，不焊死具体实现。进阶形态二 = repo memory & 初始化脚本：仓库级持久记忆 / durable state（参照 Letta git-backed MemFS、「记忆不是插件而是 harness 核心职责」）与 agent 初始化脚本（会话启动时载入项目约定 / 仓库上下文）；与 repo map（代码智能 / 上下文工程）不同物，后者是检索能力，此处是记忆与初始状态。

#### basic-tools

- filesystem：文件系统工具扩展（现有 read/write/edit/glob/grep；扩展具体范围待定）。
- database：agent 操作项目 DB（读优先，写走权限 gate）。

### M3 extension-interface (拓展接口)

判据：复杂任务可分身；外部 MCP 工具可接入；越用越强；扩展不改核心代码；DSH 双向兼容；多渠道可达。

#### subagent-delegate

实现 agent 单元，可派生 subagent 作为其内含的委派能力；
受 agent 调用的委派 agent，独立上下文执行子任务、结果汇回主 agent。两种委派模式：spawn 从零开始，fork 继承父会话已完成的轮次；子会话是持久会话，可经 `send_message` 再次唤醒，可经 `interrupt_agent` 中止当前轮次。
subagent 是 agent 的内含委派能力而非独立构成层（subagent ⊂ agent）。
**边界**：生命周期从属于调用它的 agent，不构成团队；与 agent-team 成员的区别 = 被单个 agent 直接调用 vs 按角色分工协作。

#### extend-tools

- shell：独立 shell 工具（保留原语义；有新需要则新建子功能，不重定义）。
- websearch 可靠性：多 provider 降级 / 配额管理（现有 Tavily 实现保留）。
- mcp：MCP 客户端支持 —— 外部 MCP server 工具接入工具注册表。
- MCP 深化：补齐 MCP 协议族的生产级能力 —— **tasks extension**（无状态核心上的持久工作）、**registry supply chain**（stateless gateways & registry admission、admission / drift / rollback）、**conformance engineering**（versioning / evidence / operations）、**security & authorization**（poisoned metadata / routing / MRTR state、CIMD / Issuer binding / PKCE、Issuer-Bound enrollment & tokens）；另含 apps on the stateless protocol、tool contracts、reliability / cancellation / flow control。

#### self-evolution

宿主的**特殊机制**（非普通模块）—— 学习闭环：计数器 + 轮后后台反思（受限工具集）沉淀记忆/技能 + 复杂任务后自动抽取建技能 + 技能在使用中自我改进；其中「轮后后台反思」即 **sleep-time compute / memory blocks**（compaction 后的后台反思步骤，把近期对话沉淀进记忆、不占交互；Letta 称其为「自我进化的温和形态」）；所有变更走「提议 → 评审 → 应用」分阶段门，经统一权限体系新动作域（memory.write / skill.*，默认 allow + 事件流通知，用户可收紧 ask/deny）。扩展面复用模块系统通用机制：它写入的 memory store / skill store 本身是模块（用户可创建/切换；可引入 curator 或新后端优化此功能）；反思与写入前后由 hooks 拦截；策略参数（nudge 间隔 / 反思 prompt / 门控松紧）走 config。见 refs/hermes.md（hermes background review / skill_manage / curator 源码级机制）、refs/pi.md、refs/letta.md。

#### schedule

定时任务 / 自动化（cron 式）。

#### 模块系统（plugin-system + hooks）

模块 = 运行时能力包（统一 manifest：name + 提供的能力 + config schema + 生命周期 + scope），编译时解耦（模块不静态 import 彼此）、运行时接合（registry 注册）。宿主的根 ctx 是我们自己轻量模块系统的 ctx（不重用 cordis）。宿主：registry + 模块事件总线 + 生命周期（宿主持有）+ hooks（生命周期事件订阅：PreToolUse/PostToolUse/Stop/subagent 生命周期）+ 权限 gate。scope = 声明该模块相关数据的地址（不做代码级限制，默认共享上下文，支持为模块指定隔离域）。子模块两级制：定义级（manifest + prompt 片段 + config，无代码）/ 代码级（ESM，导出 register 函数，可信代码，宿主环境兜底）；放置双位置：项目级 + 全局级。用户可创建和切换任何模块（含默认包集合）的通用能力包；kernel（最小不可变集）= 模块系统本身（registry / 事件总线 / 生命周期 / hooks 注册面）+ 权限 gate，其余（含 turn loop 与全部默认包、第一批模块）均为可切换的默认包。默认包集合：turn loop / prompt 组装 / 会话存储接口（seam，pg-micro 为默认实现）/ self-evolution 机制；第一批模块：tools（工具实现）/ transports / providers / loops 节点 / compaction / translation；plan/goals/todo/token-meter 暂不模块化（仍属默认包，非 kernel，需要时再拆）。含开放插件规范 vs 自有格式的设计决策。

#### dsh-compat

与 DSH（cordis）生态双向兼容。格式决策：**双向适配** —— 宿主内部保持轻量模型，边界适配层物化 cordis 接口（cordis 接口是进程内 ctx 对象 API，不是协议）。适配形态：**一核两面** —— 单一「上下文桥」模块，核心是映射表（我们的服务名 ↔ ctx 键；我们的事件名 ↔ cordis 事件名 + 派发模式；config schema 映射），出向面 = 薄 cordis 插件（`apply` → 引导宿主 → provide + 事件桥 + disposer），入向面 = **真 cordis Context 子宿主**（npm `@deepseek-ai/cordis`，`new Context()` + loader，即 16 行宿主，**非 mini ctx 仿造**）+ 缝适配器（把 DSH 包要读的槽位填上、桥接到我们根 ctx 的服务）+ profile 加载器（cordis.yml 子集）。出向：注册前缀键 `ctx.microAgent`（一个服务：chat/stream/session API）+ 事件桥（turn/step/tool → cordis 事件，默认 emit，拦截点用 waterfall）+ entry config（model/provider 等），与 DSH 自带 `ctx.agents` 共存（flat 命名空间；更深接缝替换 = v2，另议），可装入 DSH 或任何 cordis host（cordis.yml profile 加一条 entry）。入向：真 cordis 子宿主 + 缝适配器 + 加载器，加载 DSH 能力包（`@deepseek-ai/dsh-*` 0.0.1-rc 段，钉版本使用）与 profile（cordis.yml include/patches）。优先级：**出向先行**（面小、真 cordis host 验证映射表），入向等出向摸清 ctx 语义后再做。依赖策略：**pnpm**（项目级决定：pnpm 是更好的包管理器、且与 dsh-* 生态（pnpm workspace）对齐；cordis + dsh-* 钉版本；本地快照只作只读参照）。npm 上的 dsh-* 包 peerDeps 为真实版本号（`workspace:^` 仅存在于本地源码快照），npm 亦可安装；选 pnpm 是项目级偏好，非 dsh-compat 必需。待定：入向试点包、具体 seam 键集 / 事件映射。见 refs/dsh.md（含「cordis 接口实态」「接入机制图解」节）、本地 `docs/history/reference/deepseek-harness/`（vendor/cordis 源码 + docs/cordis-primer.md + 12 份 cordis.yml 实例）。

#### channels

多渠道入口 —— 新增渠道客户端（先选一个主流 IM 打通）走现有 http transport，agent 可在手机/IM 上被使唤；渠道 = 接入 transport 注册表的可插拔客户端。见 OpenClaw / Hermes 多渠道网关（refs/openclaw.md、refs/hermes.md）。

#### workflow

多步骤任务的编排与执行框架：将任务分解为可管理的步骤序列，支持计划制定、逐步执行与中途调整。

- plan-mode：workflow 的计划态 —— 在落地执行前先产出并确认计划（步骤 / 依赖 / 目标），用户可在执行前审阅与调整；计划状态由 activity 驱动。
当前需要修复 2 个 stale 的 plan-mode 测试（plan-mode 状态现由 activity 驱动，测试仍直接设置旧状态），恢复 63/63 全绿。

### M4 agent-role（专业角色）

判据：可为主流任务类别定制专职 agent-role，各 role 独立干活并互相交接（会话间可直接走跨会话消息，不必等完整协议）；role 定义格式统一、可切换。

#### coding（通用码农）

角色化配置（专属 system prompt / 工具集 / 模型；定义文件格式待定）；带代码智能能力（repo map / LSP 式上下文工程，具体形态待定）；独立 git worktree 做文件级隔离。

#### research（调研）

独立上下文 + web / repo 检索；与 coding 等 role 通过交接协议协作。

#### agent-dev (代理开发)

开发智能代理，包括定制本项目、从零实现和在各种框架中构建。

#### code-review（代码评审）

对 diff / PR 做评审的专职 role，可复用 coding 的代码智能能力；作为 coding 大类下的子任务角色，与 coding 平级编排。

#### 科研（research agent for science）

面向科研流程的 role：文献检索与综述、实验设计辅助、数据分析与可视化、论文写作辅助；可调用 web / repo 检索与计算工具。

#### 简历求职助手（job-hunting assistant）

面向求职流程的 role：简历撰写与优化、岗位匹配与 JD 解析、面试准备（模拟问答 / 知识点梳理）、投递跟踪。

#### 个人理财助手（personal finance assistant）

面向个人财务的 role：收支记账与分类、预算规划、投资标的资讯聚合与初步分析、报表生成；只读外部数据、写操作走权限 gate。

#### 逆向工程（reverse engineering）

面向二进制 / 协议逆向的 role：反汇编 / 反编译、符号与调用关系重建、协议报文解析；可调用代码智能与检索工具。

角色集按需扩展，上述为首批计划实现的 agent-role。

目标态草图（多角色调度示意，不限于 code / research）：

```mermaid
flowchart TB
    U["用户：桌面 UI / IM 渠道"] --> H["主会话（harness + 权限 gate）"]
    H -->|handoff = 工具调用，input_filter 裁剪交接历史| CA["编码 role"]
    H -->|handoff| RA["调研 role"]
    H -->|handoff| OA["简历求职 role"]
    H -->|handoff| FA["理财 role"]
    CA <-->|cross-session messaging（先行形态）| RA
    CA --> W1["独立 git worktree（文件级隔离）"]
    RA --> W2["独立上下文 + web/repo 检索"]
```

### M5 autonomous-runtime（自治运行）

判据：长程任务在预算/门控内可控运行、越界可熔断、失败可回滚、每次纠正沉淀为系统改进。

#### 约束与门控（action budgets / iteration caps / cost governor / HITL propose-then-commit / scope contract）

动作预算、迭代上限、成本 governor；危险动作走「提议 → 人工提交」；任务边界用 scope contract 声明。复用统一的分阶段门与权限体系。

#### 长程执行与回滚（durable execution / checkpoints / rollback）

长时任务可暂停恢复、按检查点回退。

#### 安全与失败模型（failure models / kill switch / circuit breaker / feedback ratchet）

失败分类与归因、kill switch / 熔断 / canary token、把每次人工纠正沉淀为可复用的系统改进（feedback ratchet）。

### M6 agent-team（协作团队）

判据：可按任务装配任意角色团队、可切换编排范式、有统一通信协议。

**核心概念：agent-team** —— 为完成 1 项任务、由多个 agent 并行协作组成的团队；面向单项大任务、任务完成即解散，成员是角色化（职业化）配置的 agent，由编排层组建 / 解散（agent ⊂ agent-team）。

#### actor 运行时（实现范式底座）

agent 即 actor、消息驱动、独立 mailbox 与生命周期。作为本里程碑全部编排范式的实现底座。

#### 编排范式（supervisor / swarm / hierarchical / role specialization / shared memory / consensus / debate）

多范式可切换；角色分工（planner / critic / executor / verifier）；blackboard / shared memory；投票、self-consistency、debate、协商。
#### 协作与通信协议（A2A / communication protocols / handoff routines / group chat / speaker selection / multi-session handoff / MAST 失败模型）

A2A 协议与通用通信协议、无状态编排的 handoff & routines、群聊与 speaker selection、跨会话消息、群体失败模型（MAST / groupthink）。

### M7 agent-colony（使命集群）

判据：一个常驻、无预设终点的 agent 复合生态，能自包含 agent（含其 subagent 委派能力）/ agent-team 全部层次，在用户授予的终极使命下持续自动推进。

**核心概念：agent-colony** —— 可包含 agent（含其 subagent 委派能力）与 agent-team、持续自动运作的 agent 复合生态；常驻、无预设终点，一般由用户授予一个需持续推进的**终极使命**；与 agent-team 不互斥（team 一次性、colony 跨任务常驻，team 不自动升级为 colony）（agent-team ⊂ agent-colony）。

命名说明：agent-colony（常驻复合生态）与 parallel swarm（并行 / 优化编排范式）是不同概念。

最小待定边界：终极使命的授予 / 表示 / 推进 / 终止机制、colony 常驻运行时与定时任务 / 预算熔断的关系、多用户下 colony 与使命的隔离粒度。

层级关系（四层自底向上，上层可包含下层）：`subagent ⊂ agent ⊂ agent-team ⊂ agent-colony`。

#### colony 常驻运行时

常驻、无预设终点的运行底座；以动作预算 / 成本 governor / HITL propose-then-commit 作安全边界，以 kill switch / 熔断作使命终止底座；需独立运行时（cron 不足以承载常驻）。不引入 sandbox：工具仍直接操作真实系统，权限 gate 是唯一边界；常驻自治体的权限建议单独收紧为默认 ask / HITL。

#### 终极使命（mission）

用户显式授予、需持续推进的使命；用独立 mission 对象表示（不复用 goal），由 mission loop 统管推进；终止 / 撤销走 kill switch + HITL propose-then-commit。无终点使命与预算 / 成本 governor / 熔断并存——熔断是安全底座，不取消使命。授予 / 表示 / 推进 / 终止的具体机制待定。

#### 全层容器与编组

colony 作为容器嵌套包含 agent（含其 subagent 委派能力）/ agent-team；以编排范式（supervisor / swarm / hierarchical / role specialization）与 actor 运行时作编组底座。


### M7.5 serviceization-deployment（服务化与部署）

目的：把单进程 harness 变成可打包、可部署、可扩展的服务集合；默认仍是单进程，服务化是部署形态，不改变 core 语义。

判据：一条命令拉起完整服务；会话数据不丢；单个服务可独立重启；新增一个服务不需要改核心装配。

> 本里程碑只落地单机容器化与单用户公网服务；微服务拆分与多副本扩展不在首版。设计见 `docs/ops/cloud-deployment.md`。

> 术语区分：本节的「容器」指进程 / 镜像容器（Docker / Podman），不是 M7 的 agent 嵌套容器；灰度 / 金丝雀发布仍归 M11。

#### 微服务框架（serviceization）

把现有单进程能力按稳定边界拆成可独立部署的服务：session / model gateway / tool executor / scheduler / transport。统一 RPC 契约、服务发现、健康检查、配置注入与版本协商；先做「模块化单体 + 可拆分边界」，不直接上分布式事务。服务边界优先复用模块系统与 registry，不另造一套装配。默认运行形态仍是单进程；只有需要独立扩缩、隔离故障或跨主机时才拆服务。

#### 容器化部署（containerized deployment）

提供镜像与编排：Dockerfile / compose、镜像分层、数据卷、配置与密钥注入、健康检查、日志、升级与回滚。先单机 compose 跑通，再谈多机；不做 Kubernetes 级平台（除非后续 M8 / M9 需要）。容器化不改变权限 gate 与 fs 策略，工具仍直接操作真实系统。

这两项一起做：微服务框架定义可部署单元，容器化部署提供运行与交付形态。只做容器化而不拆服务，得到的是「单进程镜像」；只拆服务而不容器化，部署与升级不可复现。


### M7.6 remote-control（移动远程控制）

判据：不打开桌面端，手机能安全地连到自己的 Agent 服务，完成看会话、发消息、中断/继续、处理审批与提问四个动作；断线重连后会话不丢，多服务器可切换。

定位：这是主线里的**移动控制面**，不是新 Agent、不是新 transport，也不替代 channels 的 IM 入口。它直接连自有 HTTP/WebSocket RPC，复用现有 session/stream 事件和 session snapshot；只做客户端与配对/认证，不复制一套 agent runtime。

移动端包含两类客户端，分别落在不同仓库，实现顺序如下：

- Kotlin 本地客户端：落在 mobile-agent 仓库，在设备上运行 core 的子集，云端只提供模型 API，不连接远程 Agent 服务；先实现。
- Flutter 远程控制客户端：落在独立仓库 flutter-agent，连接自有 Agent 服务做控制面，即下述方案；后实现。

前置依赖：M7.5 的容器化/服务化提供稳定的部署形态与令牌入口；M1 的 session 恢复提供断线后的会话基线；M3 channels 的 transport/事件接口作为复用面。flutter-agent 在 mobile-agent 实现完成后启动，并等待 M7.5 提供令牌入口。

#### Flutter Android 客户端（flutter-agent 仓库）

- 目标：Flutter 单代码库出 Android 客户端，先单服务器直连，再多服务器地址簿；会话列表、消息流、发送与中断、审批/提问、附件上传、断线重连、后台推送。
- 分期：RC0 骨架 + 配对/令牌与安全存储；RC1 会话列表、消息流、发送与中断；RC2 审批、提问、附件上传；RC3 后台推送、多服务器切换、断线重连；RC4 交互与跨端一致性打磨。
- 边界：不引入新的工具权限层级；远程控制仍走服务端权限 gate，token 只代表「能连」，不代表「能执行任意工具」。
- 约定：会话、消息、审批与事件走 agent-specs 的 v1 事实约定；配对、认证、多服务器地址簿等控制面约定由 agent-specs 的 v2 建议目标承载，标注建议采用，待 agent 实现 M7.5 后转正。

### M8 distributed-agents（群众合作）

判据：agent 可跨主机部署、经网络互联为对等节点，节点间能互相发现、寻址与通信；在无中心调度的前提下自组织形成协作网络，人类可借助该网络承载跨主体协作。

**核心概念：distributed-agents** —— 由跨主机部署、经网络互联的 agent 对等节点构成的协作网络；节点经通信协议互相发现与对话，可在无中心调度下自组织协调。与 agent-colony 的区别 = colony 是单宿主内的常驻使命生态，distributed-agents 是跨主机的对等网络（单个 colony 可作为网络中的一个节点）。

#### 网络传输与寻址（transport / discovery / addressing）

agent 节点跨主机部署，经网络传输层通信；服务发现与寻址让节点互相找到。

#### 身份与信任（identity / trust）

节点身份认证与通信授权；复用权限 gate 作唯一安全边界，不引入 sandbox（AGENTS.md 规则 7）。

#### 网络化的对等通信（A2A over network / peer-to-peer protocol）

在 M6 的 A2A 与通信协议基础上延伸到网络传输，支持节点间对话、协商与交接。

#### 去中心化编排与涌现协调（decentralized orchestration / emergent coordination）

无中心调度下的自组织协作；与 M11 的 consensus / BFT / MARL 同课题，此处写工程实现侧，M11 保留健壮与研究侧。


### M9 multi-user（服务大众）

判据：在核心用户之外可接入并服务其他用户，且每个 agent 只看到它干该用户相关工作所需的信息。这是**贯穿式架构改动**（会话 / 存储 / 配置 / 权限 / UI / channels 均需按用户隔离），不是一个单点功能；开发项目旧数据可删、不做迁移。

**核心概念：用户** —— 层外的授予者 / 观察者，不算作 agent；在 M9 之前系统只服务核心用户，本里程碑起可接入并服务其他用户。

> **用户目录约定**：`user/`（单数）= **核心用户 / 第一个用户 / 默认用户**，为进程级全局配置（permissions / fs-policy / providers / settings / loops）；`users/`（复数）= **可接入并服务的其他用户**。两者并存。

#### 用户接入与隔离

用户标识、接入、会话 / 存储 / 配置 / 权限 / UI / channels 的按用户隔离；使命与 colony 实例按 user 命名空间隔离。隔离粒度（每用户私有 colony / 共享 colony 使命按命名空间隔离）待定。

#### **用户信息区**（`users/<xxx>/`）

存储每个用户的**原始信息**，是用户数据的真值源。

#### **代理信息区**（`agents-users`，虚拟地址阵列）

在每个 agent 相关目录下，由**模块 scope 指向的虚拟地址**（scope = 声明该模块相关数据的地址，不是代码级限制），物理存储交给模块系统；存**从用户信息区提炼出的、该 agent 完成其相关工作所需的该用户相关信息**——是按 agent 切分的加工视图 / 投影，不是原始副本。

两区关系：`users/<xxx>/`（原始，真值源） →「提炼」→ `agent/users/<xxx>`（按 agent 切分的相关信息，经 scope 寻址）。「提炼」动作的机制待定（反思沉淀按 agent 切分投影，或由编排层统一提炼分发）。代理信息区复用 scope 机制，不另造隔离体系。


### M10 eval（效用评测）

判据：改动好不好由评测说话，而非感觉。

#### 当前取舍：反馈驱动，不做专门评测

预算有限，本阶段不投入专门的评测实验与基准测试。改进方向从用户实际使用的反馈中确定 —— 真实任务里的失败、摩擦与拒绝，比自建 fixture 或公开 benchmark 更能说明本项目该改什么。评测与基准相关能力作为远期选项保留，待有明确需求或资源时再启动。

#### 评测与基准（eval harness / benchmarks / eval dashboard）

fixture 任务评测框架、SWE-bench / GAIA / AgentBench / WebArena / OSWorld 等基准、LLM eval（RAGAS / DeepEval / G-Eval）、评测看板。

#### eval-driven 开发（feedback loop / evidence-backed plan / success metrics）

把评测接进开发闭环 —— 先定成功指标再动手、以证据支撑执行计划、评测结果回流驱动特性筛选。


### M11 robustness（健壮防护）

判据：在正常功能与界面都成型之后，系统能顶住恶意输入、部分失效、群体失协调与发布风险；这是「先功能实现、再界面美观、最后恶劣条件健壮」开发优先级的落点，故排在主线最后。

#### sandbox

明确不做 sandbox runner，安全边界仍是权限 gate（AGENTS.md 规则 7）。

#### prompt injection defense 完整形态（PVE / indirect）

展开注入防御的完整机制 —— PVE（prompt virus exposure）防御、间接提示注入（indirect injection，经工具结果 / 网页 / 文件等外部内容注入）的检测点、元数据投毒（poisoned metadata）与路由劫持防护、输入 / 输出分类与人工门。安全边界仍是权限 gate，不引入 sandbox。

#### 容错与共识（consensus / BFT / voting topology / agent economies / MARL）

群体决策的健壮性 —— 一致性协议 / 拜占庭容错、投票与自洽拓扑、协商与博弈、agent 经济 / 声誉激励、MARL（MADDPG / QMIX / MAPPO）。群体认知与涌现侧 —— **ToM（Theory of Mind，心智理论，agent 对他者意图 / 信念的建模）** 与 **emergent coordination（涌现协调，无中心调度下自发形成的协作秩序）**，作为「群体行为为什么会这样」的研究侧，与「不失控」的容错侧并列。

#### durability 与群体失败模型（production scaling / queues / checkpoints / MAST）

长时与规模化运行的健壮性 —— 队列 / 检查点 / 持久执行、群体失败模型（MAST / groupthink / monoculture）、生产级扩缩。

#### 渐进部署（A/B 测试 / canary / shadow deployment）

发布侧健壮性 —— LLM 特性的 A/B 实验、灰度 / 金丝雀 / 影子部署、特性开关与回滚（发布风险治理属健壮性而非评测）。

## goal-pack（新增目标，2026-11-29）

这四个目标不改变 M0–M11 的既有顺序，作为独立目标推进；具体排期在启动前再定。

### G1 增量更新（incremental update）

目的：已经运行的 agent 不靠“全量重建 / 删库重来”吸收变化，而是按差异更新配置、提示词、知识/技能和代码/部署；更新失败可回滚，已有会话和 Profile snapshot 不丢。

判据：

- 配置 / 提示词 / 技能 / 知识变更以 diff 应用，只重算变化分片，不重建全量索引。
- 每次更新有版本号、dry-run 差异和回滚入口；失败回滚不需要手工修数据。
- 更新不重置已有 session、Profile snapshot、memory 和 skill 状态；开发期允许删库，但“删库”不能作为默认更新路径。
- self-evolution 的“提议 → 评审 → 应用”复用同一条 apply pipeline，不另造一套写入路径。
- 代码 / 部署更新放在第二期，依赖 M7.5 的容器化与回滚能力；第一期只做配置、提示词、知识/技能。

边界：不引入 migrations 框架，不引入 sandbox；增量更新不是 self-evolution 本身，后者负责“提议什么”，本目标负责“如何安全应用”。

### G2 接通其他有免费额度的 C 端扣点 agent（consumer-agent bridge）

目的：把其他 C 端 agent 的免费额度 / 积分作为可选的外部 agent 后端接进来，降低单一模型 provider 的依赖；按点数计量、用完即停，不自动充值。

判据：

- 新增 `external-agent` 适配层，而不是新 transport：把外部 agent 的一轮对话归一化为现有 `token / done / error` 事件，并保存外部会话 ID 与本地 session 的映射。
- 支持至少一个真实 C 端 agent 的多轮 + 流式接入；工具调用、附件等能力按对方实际能力声明，不伪造 capability。
- 复用 token-meter / network-tracker，增加 points 维度：本次扣点、剩余免费额度、当日/当月预算；额度耗尽自动停止并回退到默认 provider。
- 鉴权只走官方 API / OAuth，或用户自己已登录的会话；不绕过配额与风控，不共享他人凭证，不逆向私有接口。
- 路由可按 Profile / 任务显式选择外部 agent，也可配置 fallback 链；默认仍走本地 provider。

边界：不做 C 端 UI 克隆，不自动付费 / 自动充值，不把外部 agent 当作可信工具执行面；它的输出仍按不可信内容处理。

### G3 Agent 自建配置（agent-authored profile）

目的：让 Agent 在任务执行中按实际需要创建或修改一份受限的 Agent Profile，并立即用它派生新会话或子 Agent；把“按需造一个专家 Agent”从人工 UI 操作变成受权限门约束、可审计的能力。

前置：复用现有 Agent Profile 的 normalize / validate / upsert 与 session snapshot，不另写配置格式；`subagent` / `subagent_fork` 先支持 `profileId` / `profileRef`，否则创建出的 Profile 只能在新会话选择器里使用。

判据：

- 新增一个 agent-facing 工具（例如 `agent_profile_author`），只接受结构化 spec：`id` / `name`、`identity` / `persona` / `instructions`、`model` / `effort`、`toolsMode` / `tools`；写入走与 `agent.upsert` 相同的校验与原子写，不直接拼文件路径。
- 首版只允许创建 / 修改非 main 的 `agents/<id>`；不得覆盖 main、不得删除被通道绑定的档；不允许写入 `hooks`、`permissions` 或任意 provider，provider 只能从已有 allowlist 选择。
- 新 Profile 的工具只能取调用方已有权限内的子集，不能借 Profile 提升工具、模型额度或 autonomy；`toolsMode=all` 在自建档中默认拒绝，除非调用方本身拥有全工具授权。
- 创建结果返回 Profile id 与摘要；随后可用 `subagent(profileId)` / `subagent_fork(profileId)` 派生，或在新会话选择器中使用；派生时 Profile 写入 child session snapshot，之后恢复不漂移。
- 每个 Profile 记录 author（agent / session）、createdAt / updatedAt 与变更 diff；`agent.list` 区分“人工创建 / Agent 创建”，支持回滚或删除。
- 支持两种生命周期：`ephemeral`（随 Task / 会话回收，不进入长期列表）与 `persistent`（显式保留）；默认 `ephemeral`，持久化需显式声明并经权限门确认。
- 失败 fail closed：id 冲突、非法 hook、工具越权、字段不合法都拒绝；不能静默回落到 all / default。
- 测试覆盖：Agent 创建 Profile、用 Profile 派生 subagent、工具子集不可越权、不能覆盖 main、ephemeral 回收、审计与回滚。

边界：不是自由形式的 Agent 工厂；不允许 Agent 任意改 base / main，或借自建 Profile 注入 hooks、权限与工具越权；不引入新 sandbox；Profile 仍是配置，不是运行时实例；不把“自己创建配置”扩大成“自己修改系统提示 / 权限策略 / 其他 Agent 的现有配置”。

### G4 管理 Agent 自动操作（conversational control plane）

目的：用户只需要通过语音或输入框与**管理 Agent** 对话，由它理解意图、规划步骤、调用管理面工具完成配置、派工、检查与收尾；用户不必学习页面路径、表单字段、配置方法和会话操作。UI 从唯一入口退为观察与人工兜底界面。

**管理 Agent** 默认由 main profile 承担，不新建一套独立运行时；它仍受同一权限门和安全策略约束。

设计与执行规划见 [`control-plane.md`](control-plane.md)：先把管理面抽象成统一命令契约，再做 G4 的对话入口。

判据：

- **管理面能力对齐**：把 UI 的 `agent / channel / config / permissions / providers / schedule / flow / session / task` 等管理 RPC 盘点成能力矩阵；日常管理动作都有 agent-callable 的结构化工具和读取回显，不把屏幕点击当作主路径。
- **意图到操作**：管理 Agent 能澄清歧义、拆解多步操作、执行并验证结果；返回“改了什么、现在是什么状态、下一步可选什么”，而不是只回一句“已完成”。
- **安全与确认**：沿用权限门；修改权限、删除配置、切换 provider、关闭通道、结束 Task 等高风险动作必须显式确认；语音场景先复述关键参数再执行；全过程记录 actor / session / tool / params / result 的可审计事件。
- **语音闭环**：语音输入经 ASR 进入同一会话，结果可 TTS 播报；语音只改变输入输出形态，不绕过文字确认与权限检查。纯语音不能静默执行不可逆操作。
- **GUI 兜底**：只有在没有稳定工具/RPC 时才允许 browser / computer-use 操作页面；必须限定域名或目标、逐步确认、脱敏凭证，且不能成为常规管理路径。
- **验收场景**：仅靠对话完成“创建一个专家 Agent → 绑定通道 → 换模型/调权限 → 建定时任务 → 派发 Task → 查看报告与验收”的闭环，中途不需要用户手动打开配置页。
- **可观测与恢复**：每次操作给出变更 diff、资源定位和失败原因；配置类变更支持回滚，失败不能留下半套配置。
- **测试**：管理面工具契约测试、意图到工具路由测试、权限拒绝与确认测试、语音转写后的确认测试、GUI 兜底不得越权测试。

实施顺序：

1. 先做能力盘点与管理面工具化，优先覆盖 agent profile、channel、config/permissions、schedule、session/task；只读写已有 RPC，不复制业务逻辑。
2. 再补确认、审计、diff 与回滚；没有这些之前不开放批量或不可逆操作。
3. 然后接语音输入与播报，复用现有 chat 事件流，不另建语音会话协议。
4. 最后做 GUI 兜底与端到端验收，明确哪些页面永远只允许人工操作。

边界：不把 UI 删掉，不绕过权限门，不把管理 Agent 做成“万能桌面机器人”；不做通用 voice-agent / computer-use 产品，只服务本项目管理面；不复制一套 UI 后端的业务逻辑，管理工具与页面共用同一 service/RPC；不因语音入口降低确认标准。

## personal-pack（不进主线，随需排期）

- auto-translate：点词翻译 / 生词本 / 发音（翻译不落库，旧会话直接删除不做迁移）。

## enhancement-pack（不进主线，随需排期）

- settings 增强：per-project / per-session 设置 + UI 热更。
- net-track 增强：请求可视化 / 调试面板。
- interaction-ux：消息排队（agent 工作时可继续发）+ 运行中中断 + 编辑重发。
- session-fork：从历史消息点派生新会话（原会话保留）。
- edit-undo：agent 文件改动的检查点/回退（写入类工具批量前打文件快照，回退走工具 + UI 入口；见 Cline checkpoints / OpenHands selective undo / Gemini /restore）。
- trajectory-standard：轨迹/经验格式标准化 —— 把会话归一化成可被 subagent / self-evolution / 调研消费的经验格式（基于 `harness-trace/` 雏形；见 Letta trajectory 包，refs/letta.md）。
- computer use / voice agents / browser agents：远期交互 / 执行形态 —— 操作桌面 GUI、语音对话（ASR→LLM→TTS）、浏览器代理；超出当前主线，随需排期。
- adb-wrap（adb 通道封装）：把 adb 原生能力（pull / push / shell / forward / exec-out）封装成 agent 工具走权限门，作为 device-link 之外的设备侧高速通道。device-link 的 base64 分片适合少量文件；批量传输（如把手机指定目录下全部图片下载到本地）走 `adb exec-out tar`，实测约 38.8 MB/s，远高于分片经 JSON 的吞吐。封装后由 agent 决定按场景选通道，不替换 device-link。

## 已实现能力

- model-provide：baseurl + apikey 走 config（providers.json）。
- agent-loop：bare-chat / stream-output / turn-step / plan-mode / prompt-assemble。
- context-compress：DSH 式上下文压缩 —— 手动 `/compact` + 自动压力触发 + context-overflow 恢复 + tool-result pruner。
- auto-translate MVP：中文输入译英发模型、英文回答译中显示、中英对照、设置开关；翻译不落库。
- subagent-delegate：spawn / fork 委派与结算回灌、树内消息与中断、subagent 树列举。

## strategic-direction

主线从单 agent 起步，经能力复用、subagent、agent-role、自治运行时、agent-team，到 agent-colony 持续生态、服务化与容器化部署、移动远程控制、群众合作、多用户、评测，最终以健壮性构建收尾；可观测性作为模块设计基本准则贯穿各里程碑，健壮性课题按「先功能实现、再界面美观、最后恶劣条件健壮」的开发优先级放在最后统一收口。

两个独立目标并行观察：G1 增量更新让运行中的 agent 按差异演进而不是全量重建；G2 外部 C 端扣点 agent 接入把免费额度作为可选后端，但不改变默认本地 provider 路径。

## 外部参照

15 份单项目文档在 `docs/refs/`，以下索引表保留外链。

### 索引

| 项目 | 定位 | 一句话 | 文档 |
|---|---|---|---|
| Hermes (Nous Research) | 自我进化个人 agent | 内置学习闭环；五支柱 memory/skills/soul/crons/self-improvement | [refs/hermes.md](refs/hermes.md) |
| OpenClaw | 个人 agent（多渠道） | local-first 个人助手，定位与我们最接近 | [refs/openclaw.md](refs/openclaw.md) |
| OpenHands | 开发 agent + SDK | v1 重构 SDK/CLI/Server；Agent Canvas 多 agent 控制中心 | [refs/openhands.md](refs/openhands.md) |
| Cline | 编码 agent SDK | 无状态 loop/有状态 runtime 分层；会话跨 surface 存活 | [refs/cline.md](refs/cline.md) |
| Goose (Block) | MCP-native 可扩展平台 | 开放插件规范 + ACP+ + meta-agent 编排 | [refs/goose.md](refs/goose.md) |
| Letta | memory-first harness | git-backed 记忆（MemFS）+ sleep-time + "记忆不是插件" | [refs/letta.md](refs/letta.md) |
| DSH（本地） | 我们的直接参照物 | 全套子系统文档；压缩/轨迹/活动模型之源 | [refs/dsh.md](refs/dsh.md) |
| OpenCode (sst) | 会话驱动 runtime | primary/sub agents + 子会话 + JS/TS 插件 + LSP | [refs/opencode.md](refs/opencode.md) |
| Claude Code (Anthropic) | 业界标准 harness（闭源） | 扩展面最全：skills/subagents/hooks/plugins/动态工作流/跨会话消息 | [refs/claude-code.md](refs/claude-code.md) |
| Gemini CLI (Google) | 开源终端 agent | GEMINI.md 层级记忆 + manifest 式扩展 | [refs/gemini-cli.md](refs/gemini-cli.md) |
| Codex CLI (OpenAI) | 开源终端 agent + 云 | 并行 subagents + /agents 面板 + codex cloud 交接 | [refs/codex-cli.md](refs/codex-cli.md) |
| Pi (badlogic) | 最小自扩展 harness | 4 工具 + 自己写扩展 + 会话树 | [refs/pi.md](refs/pi.md) |
| Aider | 终端 pair-programmer | repo map + architect/editor 双模型之源 | [refs/aider.md](refs/aider.md) |
| CrewAI | 角色型多 agent 框架 | role/goal/backstory + Flow/Crew 两层 | [refs/crewai.md](refs/crewai.md) |
| OpenAI Agents SDK | 官方多 agent SDK | handoff=工具 + guardrails + Session/RunState | [refs/openai-agents-sdk.md](refs/openai-agents-sdk.md) |

### 差距矩阵（我们的 roadmap vs 参照 agent 的共性项）

对照全部里程碑 + 增强包：

| Gap | 参照覆盖 | 我们 roadmap 状态 |
|---|---|---|
| 跨会话记忆 | **15/15 全有**（Hermes 双文件+FTS5、Claude Code auto memory、Letta MemFS、Goose Chat Recall、OpenHands parity 项、Gemini GEMINI.md、Codex AGENTS.md 回顾…） | 跨会话记忆 |
| 定时/自动化 | OpenClaw cron / Goose scheduled recipes / Hermes crons / OpenHands Automation Server / DSH schedule | 定时 / 自动化 |
| MCP 客户端 | Goose / Cline / OpenCode / Gemini / Codex / Hermes / OpenHands / OpenClaw | MCP 客户端 |
| DSH/cordis 兼容 | DSH（cordis 插件框架，"一切皆插件"） | DSH / cordis 兼容（双向适配） |
| 消息排队 / 中断 / 编辑重发 | Cline / Goose / Codex（instant_interrupt） | 消息排队 / 中断 / 编辑重发 |
| 会话 fork / 检查点回退 | Codex /fork / Pi 会话树 / OpenCode --fork / Goose fork / OpenHands selective undo / Gemini /restore | 会话 fork（Pi 会话树是完整形态） |
| 文件改动检查点/回退（edit-undo） | Cline checkpoints / OpenHands selective undo / Gemini /restore | 文件改动检查点 / 回退 |
| 多渠道入口（IM/移动） | OpenClaw（Telegram/Discord/Slack/WhatsApp）/ Hermes（同） | M3 channels（可插拔 IM 客户端）+ M7.6 remote-control（Flutter Android 控制面） |
| 轨迹/经验格式标准化 | Letta（trajectory 包）/ DSH（session-query） | 轨迹 / 经验格式标准化 |
| agent 间通信 / 交接协议 | OpenAI SDK handoff=工具+input_filter / OpenClaw team RFC / Claude Code 跨会话消息 / Codex worktree / CrewAI context+guardrail | 交接=动作（工具调用）、输入过滤 + 依赖声明 + 校验门；跨会话消息为先行形态 |
| **自我进化 / 学习闭环** | Hermes（自动建技能+后台反思+GEPA 生态）、Pi（自己写扩展）、Claude Code（auto memory）、Letta（sleep-time） | 自我进化 / 学习闭环 |
| 生命周期 hooks | Claude Code / Gemini CLI / Goose / Cline / OpenCode 插件 / Pi 扩展 | 生命周期 hooks |
| 代码智能（LSP / repo map） | OpenCode LSP / Claude Code code intelligence / Aider repo map / DSH lsp | 代码智能（tree-sitter 还是 LSP 待定） |
| 评测 / 可观测性 | Claude Code tracing / Langfuse / Phoenix / Opik / SWE-bench 系 | 评测（M10）/ 可观测性作为模块设计基本准则 |
| 自治约束 / 预算 / 熔断 / 回滚 | METR / OpenHands / Cline mistake limits | 自治约束 / 预算 / 熔断 / 回滚 |
| 通用多 agent 编排平台 | Goose meta-agent / OpenClaw team RFC / OpenHands Canvas / Codex /agents | 通用编排平台 |
| 持续生态 / 终极使命（agent-colony） | 15 参照无「常驻生态 + 授予使命」产品形态 | 独立方向：持续生态 |
| 群众合作（跨主机分布式 agent 网络） | 参照多为单宿主多 agent；A2A 为跨 agent 通信趋势 | 独立方向：跨主机部署 + 去中心化涌现 |
| 多用户（用户信息区 / 代理信息区） | 15 参照均为单用户个人 agent | 独立方向：多用户 |
| sandbox | DSH / OpenClaw (Crabbox) / Codex | 明确不做（AGENTS.md 规则 7，有意 gap） |

### 收敛趋势（15 项目 roadmap 的共性方向）

- **Session 是一等对象**：持久、跨 surface 存活、checkpoint/resume（Cline SDK、OpenClaw checkpoint+resume、OpenHands session checkpoint、DSH session-persistence seam、OpenAI SDK Session/RunState）。
- **记忆是核心能力而非插件**：Letta 明确论证，15/15 各有形态。
- **Skills 是能力打包的第一形式**（Letta / Goose / Cline marketplace / OpenClaw ClawHub / Hermes agentskills.io）。
- **Subagents → 多 agent 编排**：关键是任务跟踪与交接协议（Goose meta-agent、OpenClaw team RFC、Cline Kanban、OpenHands Canvas、Codex /agents 面板）。
- **协议标准化**：MCP 管扩展、ACP/ACP+ 管 client/agent（Goose、OpenHands、DSH、OpenCode）。
- **排程/自动化是日常 agent 标配**（OpenClaw / Goose / Hermes / OpenHands / DSH 全有）。
- **Roadmap 带"显式不做清单"**（OpenClaw won't-merge）。
- **自我扩展 / 自我进化是真实方向**：Pi（agent 自己写扩展 + 热重载）、Hermes（自动建技能 + 轮后反思 + GEPA 进化优化）、Claude Code（auto memory）、Letta（sleep-time compute）。共性安全模式 = **"提议 → 评审 → 应用" + 人工门**，与协作规则同构。
- **交接是动作（工具调用），不是消息**：OpenAI SDK handoff=工具 + input_filter + 嵌套历史摘要；CrewAI Task.context（依赖声明）+ guardrail（校验门）；Codex worktree（文件级协议）；Claude Code 跨会话消息（最轻量形态）。
- **可观测与评测成为标配**（OTel GenAI / Langfuse / SWE-bench 系 / eval-driven development）。
- **自治运行时有共性安全骨架**（action budgets / kill switch / HITL propose-then-commit / checkpoints）。
- **15 参照全是单用户个人 agent、且无「常驻生态 + 授予使命」产品形态**：多用户、agent-colony 与群众合作是独立方向，非对标补齐。