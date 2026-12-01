# Agent Profile 同构设计

状态：核心实现完成（2026-11-28）；P5 权限快照完成（2026-11-30），P6 UI 全字段往返仍待续
范围：Agent Profile 的目录、解析、继承、应用与恢复；不改变 Agent Instance 的生命周期语义。

## 1. 目标

把主 Agent、bot Agent、子 Agent、bare/transient、外部接入会话的“配置与上下文”收敛为同一套 Profile 契约。

同构的不是运行时实例，而是：

- Profile 的字段形状；
- Profile 的解析入口；
- 空值与默认值语义；
- Profile 的应用方式；
- 会话恢复时的 Profile 基线。

Agent Instance 继续共用 `Agent`、`AgentRegistry`、node-graph、轮次语义与共享服务。主 Agent 不是特殊实例，bot 也不是另一类实例；它们只是不同来源的 Profile。

## 2. 术语

- **Base Profile**：通用 Agent 基座，放在 `agent/`。它不是可寻址的 Agent，只提供默认配置和默认节点流图。
- **Agent Profile**：具体 Agent 的配置，放在 `agents/<id>/`。主 Agent 的 id 是 `main`。
- **Agent Context**：某一轮的解析结果。Profile 提供默认值，入口再叠加本轮覆盖，例如 composer 的 model/effort、channel 的 autonomy、委派时的 cwd。
- **Session Snapshot**：会话创建时持久化的 Profile 语义快照。所有后续轮次、唤醒、重启恢复都以它为基线。
- **Initiating Agent**：直接发起子 Agent 的那个 Agent 实例。bot 发起就是 bot，主 Agent 发起就是主 Agent，子 Agent 再发起就是该子 Agent。

## 3. 目录模型

目标布局：

```text
agent/                      # 通用 Agent 基座（base）
  config.json               # 通用 identity / 默认 model / 默认 toolsMode
  instructions.md           # 通用 instructions
  tools.json                # 通用工具集（可选）
  loops.json                # 通用节点流图；默认 []

agents/
  main/                     # 主 Agent Profile
    config.json             # 主 Agent identity / provider / model / effort
    instructions.md
    tools.json
    loops.json              # 主 Agent 自己的节点流图，例如翻译 hooks

  qq-bot/                   # bot Agent Profile
    config.json
    instructions.md
    tools.json
    loops.json              # 例如 channel-send

  rag-curator/
    config.json
    instructions.md
    tools.json
    loops.json
```

约束：

- `agent/` 不作为 Agent 出现在 `agent.list` 中，它只是 base。
- `agents/main/` 是普通 Agent Profile，id 为 `main`；唯一特殊之处是空绑定默认指向它，且不可删除。
- `agents/<id>/` 与 `agents/main/` 使用完全相同的文件结构和字段。
- 新 Agent 不复制 `agent/loops.json`；缺失时按 fallback 使用 base，保证通用节点流图变更能影响后续解析。

命名说明：`agent/` 与 `agents/` 单复数容易混淆。若后续允许改目录名，建议改成 `agent/base/` 或 `agents/_base/`；在改名之前，文档与代码统一使用“base”指 `agent/`。

## 4. 解析优先级

所有 Profile 走同一个解析器：

1. 读取具体 Profile 目录，例如 `agents/main/` 或 `agents/<id>/`；
2. 缺失字段或缺失文件，回落到 Base Profile `agent/`；
3. Base 也缺失时，使用 resolver 显式提供的部署默认；
4. 解析失败或非法 id，fail closed，不允许回落到默认全集。

必须避免的旧行为：

- 用 `isBot` 布尔值在 `resolveToolsMode()` 里隐式决定“空工具等于 all 还是 none”；
- 各入口自己拼 `chatOptions()`；
- 读不到 Profile 就默默使用默认可见工具全集。

允许按 source 提供不同的默认值，但默认值必须由 resolver 显式给出，并写入文档：

| source | 默认 toolsMode | 说明 |
|---|---|---|
| main | 按 `agents/main` 或 base 的显式配置 | 不再从 `agent/config.json` 读 |
| bot | `none` | 频道 Agent 不默认继承全工具 |
| child | 继承发起者 | 不额外给默认全集 |
| external | 跟 main | A2A / ACP / schedule 默认走 main |
| bare / transient | `none` | 临时会话不默认拿工具 |

### 4.1 主 Agent

`mainProfile()` 改为读取 `agents/main/config.json`，并按同一套 overlay 规则回落 `agent/`。

`agents/main/` 可以只写差异：

- 不写 tools，则使用 base 的 tools；
- 不写 model，则使用 base 的 model；
- 不写 hooks，则使用 base 的 hooks。

但主 Agent 的翻译 hooks 应该显式写在 `agents/main/loops.json`，不要依赖代码默认。

### 4.2 bot / 自定义 Agent

`loadAgentProfile(id)` 读取 `agents/<id>/`，缺失字段回落 base。

bot 的 `tools.json`、`instructions.md`、`loops.json` 仍然可以使用独立文件，但读取后必须归一成同一个 `AgentProfile` 对象。

### 4.3 子 Agent

子 Agent 不落独立 Profile 文件。它在创建时由 Initiating Agent 派生，并把派生结果写入自己的 Session Snapshot。

### 4.4 外部接入

A2A、ACP、schedule 新建的会话默认解析到 main Profile；后续允许显式传 `profileRef`。不能因为入口是自动创建就默认给全工具。

## 5. 规范化 Profile 形状

所有来源最终归一为：

```text
AgentProfile {
  id: string                         // "main" | bot id | "child:<parent>:<name>"
  source: "main" | "bot" | "child" | "external"
  parentId: string | null

  workspace: string                  // 默认运行目录；空串表示使用项目根目录

  identity: string
  persona: string
  instructions: string

  model: {
    provider?: string
    name?: string
    effort?: string
    stream?: boolean
  }

  translate: {
    enabled: boolean
  }

  tools: {
    mode: "none" | "selected" | "all"
    names: string[]
  }

  hooks: {
    mode: "none" | "inherit" | "replace"
    entries: HookEntry[]
    scope?: "root" | "tree"      // 显式授予 hooks 时使用
  }

  permissions: {
    autonomy: "default" | "supervised" | "autonomous"
    tools: Record<string, "allow" | "ask" | "deny">
  }

  meta: {
    name?: string
    description?: string
    version?: string                  // AgentCard version；不是 Profile schema 的 version=1
    skills?: AgentSkill[]
  }
}
```

`AgentSkill` 是 AgentCard 可见的稳定字段：

```text
{
  id: string
  name: string
  description: string
  tags: string[]
  examples: string[]
  inputModes: string[]
  outputModes: string[]
}
```

兼容字段（供 RPC/UI 过渡期使用，canonical 字段仍是真值）：`toolsMode`、`toolNames`、`toolsDeclared`、`loops`、`prompt`、`instructionSections`、`config`。

兼容输入：顶层 `name` / `description` / `version`（字符串）/ `skills` / `autonomy` 仍会归一为 `meta.*` 与 `permissions.autonomy`；`permissions.tools` 也接受 `[{ "name": "...", "permission": "..." }]` 数组形式。

`workspace` 是 **Profile 默认值，不是实例绑定**。Profile 可类比类定义，workspace 是构造参数的默认值；实际会话/实例的 workspace 由创建方传入，Profile 的 `workspace` 只在未传时兜底，再缺省为 `PROJECT_ROOT`。

`HookEntry` 与当前 `loops.json` 保持一致：

```text
{ on: string, slot: "before" | "after" | "onError", target: string }
```

## 6. 空值与默认语义

统一规则：

| 写法 | 含义 |
|---|---|
| 字段缺省 | 继承上一层默认 |
| `""` | 显式空值；`identity` 不允许为空 |
| `[]` | 显式空集合 |
| `null` | 禁止或归一为空，不参与“未设置”判断 |

字段级约定：

| 字段 | 缺省 | 显式空 |
|---|---|---|
| `identity` | 继承 base / main | 非法，最终必须非空 |
| `persona` | 继承 | `""` 表示无人格覆盖 |
| `instructions` | 继承 | `""` 表示无 instructions |
| `model.provider` | 继承 | 空串非法 |
| `model.name` | 继承 | 空串非法 |
| `model.effort` | 继承 | 空串非法 |
| `model.stream` | 继承 | `false` 表示显式关闭 |
| `translate` | 继承 | `{ "enabled": false }` 表达显式关闭 |
| `tools.mode` | 按 source 默认 | `none` 为空集 |
| `tools.names` | `[]` | `[]` 是合法空集 |
| `hooks.mode` | `inherit` | `none` 表示不挂 hooks |
| `workspace` | 继承 | `""` 表示使用项目根目录 |
| `permissions.autonomy` | `default` | 由入口或 source 解释 |
| `permissions.tools` | 继承 + 覆盖 | `{}` 表示不覆盖任何工具 |
| `meta.version` | 继承 | `""` 表示未声明 |
| `meta.skills` | 继承 | `[]` 表示没有 AgentCard skills |

这条规则用来消除当前分叉：UI 路径把空字段传成 `""`，channel 路径把空字段省略，导致同一个 bot 的 persona/instructions 在两边表现不同。

## 7. 子 Agent 继承规则

### 7.1 继承来源

子 Agent 的 Profile 从 **直接发起它的 Agent 的 Session Snapshot** 派生，而不是从 main Profile 回落。

继承链示例：

```text
main -> sub A -> sub B
        A 继承 main 的 snapshot
        B 继承 A 的 snapshot

bot  -> sub A
        A 继承 bot 的 snapshot

bot  -> workflow agent A -> sub B
        A 继承 bot 的 snapshot，并叠加 workflow 的 per-call 覆盖
        B 继承 A 的 snapshot
```

`subagent_fork` 与 `subagent` 使用同一套 Profile 派生规则；fork 只额外继承父会话历史，不额外继承 hooks。

### 7.2 继承字段

子 Agent 默认继承 Initiating Agent 的：

- `identity / persona / instructions`
- `provider / model / effort / stream`
- `tools.mode / tools.names`
- `instancePolicy`（如果存在）
- `permissions` 中的策略部分
- `translate` 的默认值不继承，见下节

### 7.3 子 Agent 覆盖字段

- `id`：`child:<parentProfileId>:<agentName>`
- `meta.name`：子 Agent 名称
- `permissions.autonomy`：固定 `autonomous`
- `cwd / workspace`：由委派参数决定
- `hooks.mode`：固定 `none`
- `translate.enabled`：固定 `false`

### 7.4 时点

继承发生在子 Agent 创建时，读取 Initiating Agent 的 session snapshot，写入子会话 snapshot。

- 父 Profile 后续变更不追溯影响已创建的子 Agent；
- 子 Agent 唤醒、重启、续跑都读自己的 snapshot；
- 需要让子 Agent 跟上新配置时，显式做 rebase，不隐式重读。

### 7.5 根会话唤醒

子 Agent 向 `lead` 发消息时，根会话用**自己的** snapshot 恢复；不能反向继承子 Agent 的 Profile。

## 8. Hooks 与节点流图

### 8.1 基本原则

子 Agent 默认不继承 Hooks，使用最一般的节点流程。

“最一般”指 **空 hook overlay**，不是继承全局 `agent/loops.json` 的翻译 hooks。

### 8.2 节点流图位置

```text
agent/loops.json             -> []                       # 通用基座，无 hooks
agents/main/loops.json       -> 翻译 hooks                # 主 Agent 面向用户的英语学习
agents/qq-bot/loops.json     -> channel-send 等            # bot 的频道交付
agents/<id>/loops.json       -> 该 Agent 自己的 hooks      # 可选
```

新 Agent 不复制 base hooks。`agents/<id>/loops.json` 不存在时，回落到 `agent/loops.json`。

子 Agent 不读取父 Profile 的 hooks，也不读取 main 的翻译 hooks；它读取 base 的空 hooks。

### 8.3 翻译是 hooks 驱动的用户侧功能

当前翻译由两个 hook 完成：

```json
[
  { "on": "assemble-input", "slot": "before", "target": "builtin.translate-input" },
  { "on": "model-call", "slot": "after", "target": "builtin.translate-output" }
]
```

这两个节点服务于最终用户：

- 主 Agent 的翻译用于英语学习；
- bot 的翻译用于跨语言群聊；
- 子 Agent 是内部工作单元，不直接面向用户。

因此子 Agent：

- `hooks.mode = "none"`；
- `translate.enabled = false`；
- system prompt 不出现 `translation:language`；
- 不出现 `builtin.translate-input` / `builtin.translate-output`。

不能让 `translate.enabled=true` 和空 hooks 同时存在，否则会出现“system prompt 要求用英文，但没有翻译节点”的半套状态。

### 8.4 hooks 作用域

如果未来要给子 Agent 显式授予某个 hook，需要区分：

- `scope="tree"`：树内可用，可被显式继承；
- `scope="root"`：只允许根会话执行，例如 `channel-send`、频道卡片投影。

默认全部不继承；显式授予时才按 scope 过滤。

### 8.5 引擎默认值

`core/loops/node-graph.js` 当前每次新建引擎都会无条件加载 `agent/loops.json`。拆分 base 后必须改为：

- 根会话：使用其 Profile 的 hooks；
- 子 Agent：显式传空 hooks，不执行 `_wireHooksFromOverlay()` 的全局加载；
- `core/loops/loops-config.js` 的 `DEFAULT_HOOKS` 从翻译 hooks 改为 `[]`；
- 翻译 hooks 的默认位置迁移到 `agents/main/loops.json`。

否则目录拆了，子 Agent 仍会拿到代码里的翻译默认。

## 9. 应用层

新增统一的三段式：

1. `resolveProfile(ref, source)`：找到具体 Profile 与 base。
2. `normalizeProfile(raw, defaults)`：归一形状、默认值、空值语义。
3. `buildTurnContext(profile, overrides)`：产出本轮上下文。
4. `applyContext(ctx)`：统一应用到 prompt、model、tools、hooks、translate、autonomy。

### 9.1 本轮覆盖

只允许：

- composer 的 `model / effort`
- 调用方显式 `toolNames`（测试或受限调用）
- channel capability 决定的 `autonomy`
- `cwd / workspace`
- 本轮显式 `translate` 开关（若 UI 提供）

覆盖不写回 Profile，也不写回 Session Snapshot。

### 9.2 应用点

- `assemble-system`：读 `identity / persona / instructions / instancePolicy`。
- `resolve-target`：读 `model.provider / name / effort / stream`，不再只读全局 `settings.provider`。
- `turn-start`：读 `translate.enabled`，不再只读全局 settings。
- `selectForExecutor`：读 `tools.mode / tools.names`。
- `node-graph`：读 `hooks`。
- `permissions`：`autonomy` 从 Profile/Context 来；`permissions.tools` 覆盖全局 `user/permissions.json` 中同名工具，未列出的工具仍用全局默认。

`chatOptions()` 可以保留为兼容适配器，但不再作为主路径。

## 10. Session Snapshot

给 `sessions` 增加：

- `profile_id`
- `profile_source`
- `profile_snapshot`（JSON）
- `profile_hash`（可选）

规则：

- 所有创建会话的路径都写 snapshot：UI、channel binder、subagent、workflow child、schedule、A2A、ACP。
- 所有 `chat()` / resume / wake 路径从 snapshot 构建 baseline。
- Profile snapshot 只保存默认 `workspace`；实际会话 workspace 写入 session 的 workspace 字段，创建时由实例参数覆盖，之后不随 Profile 文件变化。
- `session.prompt` 继续作为 system prompt 缓存，但不再是唯一身份来源。
- Profile 变更只影响新会话；已有会话 snapshot 不变。
- 显式本轮 model/effort 覆盖可以存在，但不改写 snapshot。
- 旧会话没有 snapshot 时，不能静默使用默认全集；应走 legacy 迁移：
  - 能从当前绑定恢复的，回填 snapshot；
  - 不能恢复的，标记 `profile_source=legacy` 并告警，工具面至少 fail closed。

这解决当前 `_wakeChild`、`_wakeRoot`、schedule 投递、进程重启各自退回默认的问题。

## 11. RPC 与入口语义

- `mainProfile()` 从 `agents/main/config.json` 读。
- `profileFor("")` 解析到 `agents/main`。
- `profileFor(invalidId)` fail closed，不能回落到默认全集。
- `agent.list` 的 `main` 来自 `agents/main`；`agents` 列表排除 `main`。
- `agent.upsert` 空 id 或 `id="main"` 写 `agents/main`。
- `agent.get("main")` 可正常返回主 Agent。
- `agent.delete("main")` 拒绝。
- `agent/` 不出现在 `agent.list` 里。
- `chat.send` 的 `agentId="main"` 合法；空 `agentId` 仍表示 main。
- UI 的会话预设不能只存 `localStorage`；至少要把 `profile_id` 写入 session，或由服务端在会话创建时固定。

## 12. 迁移步骤

1. 将现有 `agent/config.json` 迁移到 `agents/main/config.json`。
2. 将现有 `agent/instructions.md` / `prompt` 迁移到 `agents/main/`。
3. 将现有 `agent/loops.json` 迁移到 `agents/main/loops.json`；没有文件时写入翻译 hooks。
4. 在 `agent/loops.json` 写入 `[]`，作为通用基座。
5. `agent/config.json` 保留为 base 通用配置；缺失时从 `assets/agent/` 物化。
6. `assets/` 增加 `assets/agents/main/`，与 `agents/main/` 同构。
7. 更新 `lib/agent-profile` 的默认路径、`agentsDir`、`mainFile` 和测试夹具。
8. 旧 session 按第 10 节回填 snapshot。

迁移期间允许临时兼容：

- `agents/main` 不存在时，回退旧 `agent/config.json` 并告警；
- 但新会话一旦创建，必须写入明确的 `profile_source`，不能长期停留在 legacy。

## 13. 分阶段实施

### P0 契约

- 写 `AgentProfile` 类型、`normalizeProfile()` 空值表、目标字段矩阵。
- 加 fail closed、base fallback、子继承的纯函数测试。
- 不改运行行为。

### P1 目录与解析

- 主 Agent 迁到 `agents/main`。
- `agent/` 改成 base，`loops.json` 默认 `[]`。
- `resolveProfile()` 成为唯一入口。
- `chatOptions()` 退居兼容层。

验收：同一 bot 配置经 UI、channel、channel-listen 解析出的 Profile 深度相等；main 从 `agents/main` 读取。

### P2 Session Snapshot

- 加 `sessions.profile_snapshot` 等列。
- 所有 session 创建路径写 snapshot。
- `chat()` 改为 snapshot baseline。
- 旧会话迁移与告警。

验收：重启后 `_wakeChild`、`_wakeRoot`、schedule 投递不再出现工具面回退。

### P3 统一应用

- 新增 `buildTurnContext()` / `applyContext()`。
- provider / stream / translate 不再只读全局。
- hooks 由 Profile 决定，入口不再各自传 `loops`。
- 删除入口层临时字段拼装。

验收：同一个 Profile 在 UI 和 channel 得到相同 model/provider/stream/translate/tools。

### P4 子 Agent

- `parentChatCtx` 携带完整 Profile 或 `profileRef`。
- `spawn / spawnFork / startChild / _wakeChild` 共用一个 child context builder。
- `hooks.mode = "none"`，`translate.enabled = false`。
- workflow `agent({ model, provider })` 真正生效。
- `_wakeRoot` 使用 root session snapshot。

验收：

- bot 发起子 Agent，子 Agent 的 identity/model/tools 来自 bot；
- 主 Agent 发起子 Agent，来自 main；
- 子 Agent 再发子 Agent，来自该子 Agent；
- 所有子 Agent 无翻译 hooks、无 `translation:language`；
- `toolsMode=none` 的 bot 派生子 Agent，经 spawn、fork、workflow、重启唤醒、子发消息给 root，全程不出现默认工具。

### P5 Hooks / Permissions / instancePolicy

- `hooks.mode` 明确 `inherit / replace / none`。
- 空 hooks 不再意外清空全局。
- 子 Agent 权限 scope 已明确：继承发起者 Profile 的 `permissions.tools`，`autonomy` 固定 `autonomous`；全局 `permissions.json` 只做未列工具的默认。
- `instance:instructions` 要么接群/频道配置源，要么删除该段。

### P6 UI 与文档

- 配置页能完整往返所有 Profile 字段。
- 保存不再丢 `stream / translate / reasoningControl / web`。
- 主档 instructions.md 清理规则明确。
- 文档字段表、默认值、优先级与代码一致。

## 14. 验收清单

1. 同一个 bot Profile，经 UI、channel sink、channel-listen 三条入口，得到同一个规范化 Profile 和同一组本轮上下文。
2. 空 `identity/persona/instructions` 在三条入口语义一致。
3. 主 Agent 从 `agents/main` 读取；`agent/` 不出现在 `agent.list`。
4. 新 Agent 未写 `loops.json` 时，使用 `agent/loops.json` 的通用节点流图。
5. 子 Agent 的 core 字段来自直接发起者；hooks 为空；translate 关闭。
6. `toolsMode=none` 的 bot 派生子 Agent，spawn / fork / workflow / 重启唤醒 / 子发消息给 root，工具面都不扩大。
7. workflow `agent({ model, provider })` 实际改变子 Agent 的模型路由。
8. 非法 agent 绑定 fail closed，不落到默认全集。
9. 配置保存后所有字段可往返，不再出现“保存一次就丢字段”。
10. 旧 session 迁移有明确结果：回填成功、或 legacy 告警且工具面安全。
11. `instancePolicy` 有真实来源，或从 system prompt 中删除。
12. 全量测试与架构扫描通过。

## 15. 非目标

- bare 仍然不持久化、无工具、无 skill/MCP。
- 子 Agent 仍然一轮结束释放实例。
- channel 的 `canPromptUser` 仍然决定 supervised / autonomous。
- 全局 `BASE_POLICY`、skills、MCP、权限文件仍是部署级；Profile 只携带 `permissions.tools` 覆盖，不复制整份全局权限文件。
- 不为了“同构”把主 Agent、bot、子 Agent 的生命周期强行做成一样。

同构的目标是：同一套 Profile 契约、同一套解析、同一套应用、同一套恢复基线；生命周期和交付面的合理差异保留。

## 16. 实现状态（2026-11-28）

已落地：

- `lib/agent-profile/index.js` 是 facade；base / main / bot 解析与规范化在 `normalize.js`，子派生与 snapshot 往返在 `snapshot.js`，RPC 扁平视图在 `view.js`，settings 合并在 `settings.js`；
- 目录迁移：主档读 `agents/main/`，`agent/` 作为 base；`agent/loops.json` 为 `[]`，翻译 hooks 写在 `agents/main/loops.json`；
- `AgentRuntime` 在每轮解析 profile，首次写 `sessions.profile_snapshot`，后续轮次/唤醒以 snapshot 为基线；
- node-graph 不再读全局 hooks，按 `ctx.loops` 或 `agent.profile.hooks` 装配；
- 子 Agent 从直接发起者的 snapshot 派生，固定 `hooks=none`、`translate.enabled=false`、`autonomy=autonomous`；
- A2A / ACP / schedule / channel binder 在 session 创建时写入 profile snapshot；
- `agents` RPC、chat、launcher、channel-listen 统一传 canonical profile；
- storage 增加 `profile_id/profile_source/profile_snapshot/profile_hash`，旧库逐条 ALTER 迁移。

验证：`npm test` 668 tests / 665 pass / 3 skipped / 0 fail；`npm run graph` 318 nodes / 471 edges，12 条架构规则无违规。

仍待续：

- `permissions.json` 的 `default` 与 `fsPolicy` 仍是部署级、每轮读取；Profile 的 `permissions.autonomy`、`permissions.tools` 已进入 snapshot；
- 默认 `workspace`、`meta.version`、`meta.skills` 已进入 profile 规范化与 snapshot；`permissions.tools` 已在 `turn-start` 合并进本轮工具门；
- UI 尚未暴露 `workspace / version / skills / permissions.tools` 的完整编辑，保存依赖后端保留未知字段；
- `linear` 仍是冻结对照基线，不接入 `ctx.translate / ctx.loops`；默认 node-graph 已接入；
- `loops.get` / `loops.upsert` 已支持 `id`，按 `agents/main/loops.json` 或 `agents/<id>/loops.json` 读写；UI 的 bot 保存仍走 `agent.upsert` 以保持 profile 文件原子写入。
