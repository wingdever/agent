# agent 架构

项目架构约定与公共层说明。跨层术语（产品能力、工具包、工具权限面、运行槽位）见 `docs/glossary.md`。

## 1 阶段价值判断

当前个人开发阶段的取舍顺序：**功能面 > 可维护性 > 安全性**。

- **功能面**：能力可表达、可组合、可扩展；不为未发生的规模提前抽象。
- **可维护性**：依赖方向、组合根、测试与文档可理解；不为「更架构」拆目录。
- **安全性**：最后打磨，不阻塞功能演进。

跨过以下任一边界，安全立即成为准入门禁：

- 管理面、终端或文件能力暴露到非 loopback；
- 多用户、多租户或远程写命令；
- 凭据、支付、隐私数据进入信任边界；
- 对外承诺 SLA 或进入生产部署。

这是阶段性资源分配，不是长期原则或安全豁免。生产部署、多用户/多租户、远程控制或对外 SLA 前必须重新评估。

规则的可执行形态在 `scripts/graph/arch-rules.json`，由 `node scripts/graph/scan.js`（或 `pnpm graph`）求值；本文档是规则集的设计依据，改动分层边界时两处同步。历史评审与改造路线见 `docs/history/architecture-review.md`（历史快照，不替代本文档的规范地位）。

## 2 分层全景

依赖严格单向，箭头表示「可以依赖」。

```mermaid
flowchart TB
    subgraph E["入口"]
        L["launcher.js<br/>选 UI、起 transport"]
    end
    subgraph A["应用层"]
        CORE["core/<br/>会话 · 循环 · 上下文 · 模型 · 存储 · RPC"]
        TOOLS["tools/<br/>可替换工具插槽"]
        UI["ui/electron · ui/web<br/>客户端外壳与渲染"]
    end
    subgraph B["公共层"]
        LIB["lib/<br/>与宿主无关的公共设施"]
    end
    subgraph F["叶子"]
        PROV["providers/<br/>供应商适配"]
        SCR["scripts/<br/>开发脚本"]
        NONE(("无应用层依赖"))
    end

    L --> CORE
    L --> UI
    CORE --> LIB
    TOOLS --> LIB
    CORE -.->|仅 registry 扫描| TOOLS
    UI -.->|HTTP / IPC| CORE
    PROV --- NONE
    SCR --- NONE
```

| 层 | 职责 | 可以依赖 | 禁止依赖 |
|---|---|---|---|
| `lib/` | 与宿主无关的公共设施：纯函数、无状态工具、进程内共享访问器 | Node 内置与第三方包 | 全部应用层 |
| `core/` | 会话、agent 实例与输入队列、循环、上下文、模型通信、存储、RPC、节点图执行 | `lib/`、内置与三方包；经 registry 扫描 `tools/` | `ui/`、`providers/`；除 registry 外不直接依赖 `tools/` |
| `tools/` | 通过 `registry.json` + `run.js` 扫描加载的插槽实现 | `lib/`、内置与三方包；运行期经 `exec.capabilities` 拿 core 能力 | `core/`（源码级）、`ui/`、`providers/`、`scripts/` |
| `launcher.js` | 组装入口：选 UI、起 transport | `core/`、`ui/electron`（经 `UIS` 注册表） | `tools/`、`providers/` |
| `ui/electron` · `ui/web` | 客户端外壳与渲染，只呈现不承载业务 | 客户端内部、浏览器 API、`ui/web/vendor` | `core/`、`tools/`；与 core 只走 transport |
| `providers/` | 供应商适配叶子 | 内置与三方包 | 其余全部应用层 |
| `scripts/` | 开发脚本（图谱扫描、架构检查） | 内置与三方包 | 应用层全部 |

## 3 受控通道

三组窄通道承载所有跨层调用，其余直连视为违规。

```mermaid
flowchart TB
    subgraph S1["core → tools"]
        direction LR
        REG["core/tools/registry.js<br/>扫描 registry.json + run.js"] -->|唯一位置| TOOL["tools/"]
    end
    subgraph S2["tools → core"]
        direction LR
        POL["core/policy/index.js<br/>只读 facade"] -->|exec.capabilities| CAP["获授权限"]
    end
    subgraph S3["client → core"]
        direction LR
        UI["ui/"] -->|RPC 命令 + 事件通道| TR["core/transports"]
    end
```

- `core → tools` 只发生在 `core/tools/registry.js`；其他 core 文件依赖 `tools/` 即违规。
- `tools → core` 只走工具权限面：服务登记 `<domain>.<verb>` 权限标签，`core/policy/index.js` 按标签提供只读 facade，装配节点按工具 `registry.json` 的 `requires` 取出子集放进 `exec.capabilities`。工具代码只出现标签，不出现 core 服务类型名，也不 `require` core；新工具因此只需一个目录。见 `docs/agents/capabilities.md`。
- `client ↔ core` 的边界是消息，不是模块：UI 通过 RPC 命令（`<domain>.<verb>`）与事件通道交互；渲染层不得 `require` core，core 也不得引用 UI 文件或类型。
- transport 是可替换实现，不是第三层：HTTP / IPC 位于 `core/transports/`，经 `core/transport.js` 注册表选取；客户端不得假设某个 transport 存在。

## 4 层内边界

组合根是唯一装配点，反方向依赖禁止。

```mermaid
flowchart TB
    ROOT["core/index.js<br/>唯一组合根 · 终点"]
    subgraph D["子域"]
        DI["&lt;domain&gt;/index.js<br/>唯一对外入口"]
    end
    subgraph R["运行时模块"]
        RT["core/agent.js<br/>core/subagent-runtime.js"]
    end
    subgraph H["根级共享契约"]
        RS["core/*.js"]
    end
    ROOT --> DI
    ROOT --> RT
    ROOT --> RS
    RS -.->|只能经 index.js| DI
```

- 跨子域只调用对方 `index.js` 的导出，不直接 `require` 对方内部文件（如不从 `core/loops` 直连 `core/storage/store.js`）。每个顶层 core 目录必须有 `index.js`；allowlist 为空。
- `core/index.js` 是唯一组合根也是终点：core 内任何文件不得反向 import 它。`core/agent.js`、`core/subagent-runtime.js` 是运行时/组合模块，除运行时模块互相依赖外，子域与根级共享模块都不得直接 import，需要时由组合根注入。
- 根级 `core/*.js` 是共享契约，不是子域内部人：除组合根外访问子域只能走 `<domain>/index.js`，不直达 `context/messages.js`、`tools/executor.js`、`storage/store.js` 这类内部文件。
- ACP / A2A 是边缘适配器，不是新运行时：两者都通过 `AgentRuntime.chat` 驱动同一套 session/turn，只把外部协议映射到内部概念；A2A 的 Task/Context 不反向侵入 `turns` / `messages` 语义。见 `docs/runtime/a2a.md`。
- 浏览器是工具功能，不是新循环：`core/browser` 只拥有 Chromium 进程与按 `sessionId` 隔离的 `BrowserContext`；`browser_*` 工具经 `exec.browser` 调用它，不把页面状态写入 `turns` / `messages`。见 `docs/runtime/browser.md`。

## 5 公共层 lib

```
lib/
├── paths/             项目根定位（PROJECT_ROOT）
├── tool-result/       结果整形、截尾、spill（SPILL_ROOT 由 paths 派生）
├── fs-observe/        读前写观察与版本 CAS
├── shell-env/         托管 DSH_* 环境
├── skill-content/     技能内容渲染与转义
├── skill-policy/      名称校验（names.js）与可调用性判定（policy.js）
├── skill-instance/    活跃技能注册表访问器
├── workflow-runtime/  脚本机制：meta 校验、钩子、并发槽、返回值物化（子代理以 childPort 注入）
└── todo-state/        turn 内 todo 投影的存取原语
```

每个子目录以 `index.js` 为入口；`lib/README.md` 记载各目录职责与准入判据。

机制在 lib，策略与装配在 core：

```mermaid
flowchart LR
    subgraph L["lib · 机制"]
        SC["skill-content<br/>skill-policy"]
        SI["skill-instance"]
        TS["todo-state"]
        WR["workflow-runtime"]
    end
    subgraph C["core · 策略与装配"]
        SK["core/skills<br/>provider 合并 · 发现 · 缓存失效"]
        CI["core/index.js<br/>setSkillsRegistry"]
        TU["turn-start<br/>决定 reset 时机"]
        WF["core/workflow<br/>委派适配 · run/取消 · 事件"]
    end
    SK --> SC
    CI --> SI
    TU --> TS
    WF -->|注入 childPort| WR
```

- 入 `lib/` 需同时满足：无宿主依赖（不 import `core/`、`tools/`、`ui/`）；被两个以上层次使用，或虽单层使用但语义上属对外契约（如工具结果整形）；状态归属清晰（生命周期由谁驱动、键是什么、何时释放）。不满足第一条留原层，不满足第二条不提前下沉。
- 整体位于 lib：`tool-result`、`fs-observe`、`shell-env`。
- `skill-content` 与 `skill-policy` 是从技能子系统抽出的纯函数；`core/skills/registry.js`、`filesystem.js` 负责 provider 合并、发现与缓存失效，留在 core。两侧共用 lib 的同一份实现，保证模型看到的 `<skill_content>` 只有一种形状。
- `skill-instance` 是进程内活跃注册表访问器：`core/index.js` 启动时 `setSkillsRegistry`，`skill` 工具经 `getSkillsRegistry` 读取；装配时序由 core 负责，不可颠倒。
- `todo-state` 只提供按 `sessionId` 的存取与重置原语；重置时机由 core 的 turn-start 节点调用 `reset()` 决定，`todo_write` 工具调用 `set()`。lib 不承载「何时重置」语义。
- `workflow-runtime` 只提供脚本机制：`meta` 校验、脚本编译与执行、六个钩子、并发槽、返回值物化；子代理经注入的 `childPort` 交给它。`core/workflow` 负责把子代理委派适配成 `childPort`、管理 run 与取消、发领域事件；`tools/agent/workflow` 负责模型侧参数与渲染。
- 需要绝对路径的公共设施统一经 `lib/paths` 的 `PROJECT_ROOT` 派生，不依赖模块自身 `__dirname` 深度；`tool-result` 的 spill 目录由此定位到项目根下 `tmp/tool-output`。
- 进程内共享状态（读前写观察表、todo 投影、技能注册表引用）以 `sessionId` 为键，`null` / `""` 统一映射到 `__bare__`。有状态模块必须导出重置入口，时机由 core 的 turn 生命周期驱动，不由写入方决定；状态不落库，持久化走 `core/storage` 的事件溯源。

## 6 账号接入

账号接入 = 一个已认证的外部账号绑定。判据只有一条：**谁的身份在执行**。

```mermaid
flowchart TB
    subgraph K["平台签发的钥匙"]
        direction LR
        TEN["tenant_access_token<br/>app_id + app_secret · 机器人"]
        USER["user_access_token<br/>OAuth 同意 / 本地已登录 CLI · 自然人"]
    end
    subgraph S["插槽"]
        direction LR
        CH["channel<br/>平台推事件"]
        PX["proxy<br/>模型在 turn 内调用"]
    end
    TEN --> CH
    USER --> PX
```

同一个自建应用可同时签发两套 token，但契约不可混用：channel 不以人的身份写文档，proxy 不订阅群事件。

| 角色 | 职责 | 拥有 core 生命周期 | 现状 |
|---|---|---|---|
| host | 启动、监督、退出时收拾 | 是 | `launcher.js` |
| presenter | 渲染事件流与本地交互 | 否，依附 host | Electron renderer、`ui/web` |
| channel | 外部事件入站、外部消息出站 | 否，独立生灭、可远程 | `channels/` |
| proxy | 以某人身份执行一次动作 | 否，按需 | `proxies/` |

前三者与 proxy 不得互相冒充实现同一个契约。channel 的契约以外部平台约束为蓝本（ack 时限、事件重投、多用户、发送配额），host 与 presenter 没有这些约束，proxy 也没有入站事件；强行合并会把约束稀释成可选。

- 插槽的单位是驱动（`<slot>/<type>/index.js`），配置的单位是实例（`user/<slot>.json` 的一条）；同一驱动可接多个账号。
- 两类账号共用基础 `accounts/`，只做四件事：凭据生命周期（`auth/`）、错误分类（`errors.js`）、出站节奏与分段（`outbound/`）、驱动发现与实例配置（`registry-kit.js`）。
- `channels/`：入站幂等（`event_id`）、每会话串行、事件投影、能力画像（含 `ackDeadlineMs`）；会话按 `ch:<type>:<instanceId>:<conversationKey>` 三段隔离，两个实例不串话。
- `proxies/`：`whoami` + `scopes` + `call`；无入站、无常驻；`scopes` 是授权范围与模型侧能力边界的唯一真源。
- 不提供通用消息抽象——表达哪条消息、发成卡片还是文本，留在驱动。`channels/fake/` 与 `proxies/fake/` 是无凭据可跑的受约束假驱动，兼作测试基座；`channels/feishu/` 是第一个接真实平台的驱动，`proxies/lark/` 是 proxy 侧第一个真实驱动。
- 插槽只从入口层进入 core：`launcher.js` 装配实例 → `createCore({ proxies })` → `core/policy/index.js` 的 `createRuntimeSlots()` 包成运行槽位；`services/*/cli.js` 是另一类入口层，被系统托管的服务进程从这里启动自己的运行时。tools 只拿到槽位句柄与获授权限，不 import `proxies/`、`channels/`；core 也不 import 这两个目录。
- 凭据只存在于 `user/`，出了该目录视为泄漏；不得进日志与 `data/store.db`。
- 事件模式决定部署前提：`ws` 只需出网，`webhook` 必须有公网 HTTPS 入口；云沙箱只能承载前者。

设计与断言清单见 `docs/accounts/`（`accounts.md`、`channel.md`、`proxy.md`）。

## 7 启动与装配

入口层完成 UI、transport、core 与工具权限面的装配：

```mermaid
sequenceDiagram
    participant L as launcher.js
    participant U as UI
    participant C as core/index.js
    participant P as core/policy
    participant T as tools

    L->>U: 经 UIS 注册表选 UI 并启动
    L->>C: 起 transport，createCore({ proxies })
    C->>P: createRuntimeSlots()
    P-->>C: 运行槽位句柄
    C->>T: 按 requires 注入 exec.capabilities 与槽位
```

## 8 对话主流程

客户端经 RPC 发起对话，core 驱动循环并把结果以事件回传：

```mermaid
sequenceDiagram
    participant U as ui/
    participant T as core/transports
    participant C as core · agent 实例
    participant M as 模型通信
    participant X as tools
    participant S as core/storage

    U->>T: RPC 命令（chat.send）
    T->>C: handle(request, emit)
    C->>S: 建 session/turn/step，落 user 消息
    C->>M: streamChat(messages, tools)
    M-->>C: 文本 + tool_calls
    C-->>U: token 事件 → delta
    opt 模型返回 tool_calls
        C->>X: 权限判定 + execute(call)
        X-->>C: 工具结果
        C->>M: follow-up streamChat
    end
    C->>S: 落 assistant 消息，收尾 turn/step（事件溯源）
    C-->>U: result 事件 {sessionId, stepId, text}
```

## 9 规则执行

`scripts/graph/arch-rules.json` 是规则唯一可执行来源，severity 为 `error` 的违规使求值以非零码退出。新增或调整边界时先改本文档，再改规则文件；两者不一致时以本文档为准并立即修正。检查只读：不自动修复、不自动改写源码。

| 规则 | 约束 |
|---|---|
| `lib-is-a-leaf` | `lib/` 不得依赖任何应用层 |
| `tools-no-core-internals` | `tools/` 不得依赖 `core/`，无文件级豁免 |
| `core-tools-only-via-registry` | core 只经 `core/tools/registry.js` 加载 `tools/` |
| `tools-only-via-capabilities` | tools 只经 `exec.capabilities` 访问获授权限，不出现 core 服务类型名 |
| `portDomains` | 端口子域只允许声明的访问者经 `index.js` 进入；当前端口是 `core/transports`，唯一访问者是 `core/transport.js` |
| `core-domain-public-api` | 跨 core 子域只调用对方 `index.js` 的导出，allowlist 为空 |
| `core-runtime-boundary` | 组合根是唯一装配点，子域与根级模块不直接 import 运行时模块 |
| `core-root-public-api` | 根级 `core/*.js` 访问子域只走 `<domain>/index.js`，allowlist 为空 |
| `accounts-is-shared` | `accounts/` 是叶子，不依赖应用层与两个插槽 |
| `channels-no-core-internals` / `proxies-no-core-internals` | 两个插槽只经 transport `POST /api/call` 访问 core，互不依赖 |
| `no-static-cycles` | 静态依赖环报告，既有耦合按其逐条收敛 |

当前求值结果为零违规；任一条规则出现违规都会使 `pnpm graph` 以非零码退出。

## 10 模块扩展名

- `launcher.js`、`lib/`、`core/`、`tools/`、`providers/`、`scripts/` 与 `ui/` 的源码一律使用 `.js`。根 `package.json` 声明 `"type": "module"`，`.js` 即 ESM，不再需要 `.mjs` 这种单文件强制 ESM 的历史写法。
- 唯一例外：`ui/electron/preload.cjs`。preload 脚本运行在渲染进程的受限上下文，必须能按 CommonJS 加载；在 `"type": "module"` 下叫 `.js` 会被当作 ESM 解析并启动失败。这是平台约束，不是风格选择。
- 相对引用必须写全扩展名（`"./store.js"`，不能 `"./store"`）：ESM 不做扩展名补全。改扩展名是一次全图手术，引用点必须同批修改。
- 新增文件不得使用 `.mjs`；若确有需要按非默认方式解析的模块，先在本文档增补理由再落地。
