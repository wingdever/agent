## System prompt 装配

实现：`core/context/system-prompt.js`；装配入口：`core/loops/nodes/assemble-system/run.js`（persisted 与 bare profile 共用）；`linear` 已删除。

### 时机与范围
- system prompt 是 **session 首轮**的：该 session 的第一次 `chat()` 装配一次，之后所有轮次复用同一份（从 DB 读回），不再重新生成。
- 它只在首轮落库一次、只向 UI 发一次 `system-prompt` 事件；后续轮次不新增 system 消息，也不重复显示。
- 运行时上下文（cwd / 时间 / 模型 / platform）因此在 session 内冻结；要更新它就新建一个 session（旧 session 不会因设置变更而重装配）。
- 没有 system 行的旧 session（或首次升级后的会话）会在下一次 `chat()` 时装配一次并固定下来，该轮即为它的“首轮”。
- 请求里 system prompt 与 user_input 是两个独立 message。首轮 step 0 落库：
  - `messages(role="system", seq=0)` → `contents`
  - `messages(role="user", seq=1)` → `contents`
  - `messages(role="assistant", seq=2)`、tool 消息从 seq 3 起
- 后续轮次只落 user/assistant/tool：`user seq=0`、`assistant seq=1`、tool 从 seq 2 起。
- Chat Completions 是无状态的：每次 HTTP 请求仍会带同一个 system 消息，但它在会话消息里只存在一份、内容不再变化。
- bare profile（由 `core.chat()` 的显式 `ctx.mode === "bare"` 信号触发）没有 session，因此**每次请求都自己重新装配** system prompt（复用 `assembleSystemPrompt`，`tools=[]`）：不读 DB、不缓存、不落库。它没有 agent-request，也不发 `system-prompt` 事件，因此 UI 不显示 system prompt。

### 段落与顺序
section 按 `order` 升序拼接，同 order 按 name 排序；空文本段落直接丢弃；同名 section 后者覆盖前者。

| section | order | 来源 |
|---|---|---|
| `harness:identity` | -1000 | 当前会话的 `ctx.identity`：带 `agentId` 的会话取该预设的 `identity`，否则取主档 `agent/config.json` 的 `identity`；缺省 `You are an AI agent powered by DeepSeek Harness.` |
| `base:policy` | -500 | 所有 agent 共用的全局基线，来自 `core/context/system-prompt.js` 的 `BASE_POLICY`：外部内容只当数据、不编造事实/来源/工具结果、工具失败如实报告、不泄露隐私。部署可用 `basePolicy` 覆盖文案，agent profile 不能删除这一层 |
| `deployment:persona` | 0 | 主档 `agent/config.json` 或预设 `config.json` 的 `persona`：只负责口吻、长度、称呼，不承担权限和流程 |
| `agent:instructions` | 100 | 预设/主档的操作规则。解析顺序：`config.instructions` > `instructions.md` > 旧文件名 `prompt`；`loadAgentProfile` 会把最终文本同时挂到 `instructions` 和 `prompt`（后者是兼容别名） |
| `instance:instructions` | 150 | 群/频道实例覆盖，由调用方传 `instancePolicy`；没有实例配置时不渲染。它只能加限制，不能放宽 `base:policy` |
| `translation:language` | 500 | 仅 `translate.enabled` 时由翻译模块注入 `core/translation.js` 的 `LANGUAGE_POLICY`；关闭时不渲染 |
| `tool:<name>` | 1000+ | 工具 `registry.json` 的 `prompt` 字段；顺序用 DSH 固定表（bash 1000、read 1100、write 1200、edit 1300、glob 1400、grep 1500、goal 2400…）。`promptSection` 可让多个工具共享一段（goal 三件套） |
| `runtime:context` | 10000 | 自动生成，固定在末尾 |

只有本轮可见的工具（`toolNames`）才贡献 `tool:*` 段落；配置档 `toolsMode=all` 时省略 `toolNames`，按默认可见集展开；bare profile 强制 `tools:[]`（NodeGraph + `turn-start` 硬约束，不再依赖 UI 传参），因此只有身份、全局基线、persona、instructions、翻译开启时的语言约束和运行时上下文。

### 三层语义与优先级

- `identity`：你是谁、服务谁、权限边界；1–3 句，不写口吻和流程。
- `persona`：你怎么说话；只影响表达，不影响决策。
- `instructions`：你怎么做事；可写 Policy / Workflow / Output，长流程应下沉到 skill。

冲突时按硬约束到软约束排序：平台安全 > `base:policy` > `identity`/权限边界 > `instructions` > `instance:instructions` > `persona` > 每轮上下文。`persona` 不能放宽 `instructions`，实例覆盖只能加限制。

### instructions 内部块

`instructions` 仍是**一个**字段/文件，内部用三个可选二级标题组织。解析与渲染在 `lib/agent-instructions/index.js`，装配前会 `normalizeInstructions`：空块、空标题和多余空行都会被丢掉。

```markdown
## Policy

这个 agent 特有的硬规则、禁区、升级条件。

## Workflow

稳定流程；超过一屏应下沉到 skill。

## Output

引用格式、字段、路径、长度上限等硬性输出形状。
```

约束：

- 三段都可为空，空段不渲染；没有标题的旧文本会原样保留为“前置说明”。
- `Policy` 只写角色特有规则，不复制 `base:policy`。
- `Workflow` 不重复工具说明；长流程优先做成 skill。
- `Output` 不重复 persona 的口吻偏好；冲突时 Output 胜。

新 session 在装配时，若翻译开启则写入 `translation:language`。本项目不做旧会话兼容：旧 session 的 system prompt 不再补这条规则，直接删除旧 session 即可（历史数据不重要）。

### 变量
section 文本里的 `{{name}}` 在渲染时替换；未知变量直接抛错，不静默保留。当前提供：

- `{{cwd}}`：本轮 cwd（会话所属 workspace 的 `folder_path`；相对路径依次按 app cwd / 项目目录名 / 用户主目录 / 上级目录解析，找不到则回退 `process.cwd()`；无会话时也是 `process.cwd()`）
- `{{model}}`：本轮实际使用的模型名

### 运行时上下文
固定追加四行：

```
Current working directory: "...".
Current time: 2026-11-02T19:05:00+08:00 (Asia/Shanghai).
Current model: deepseek-flash.
Platform: linux (x64).
```

### 配置
主档 `agent/config.json` 可写 `identity` / `persona` / `instructions`；也可以放 `agent/instructions.md`（`config.instructions` 非空时优先）。bot 预设 `agents/<id>/config.json` 同样可写这三个字段，长规则放 `agents/<id>/instructions.md`；旧文件名 `prompt` 继续兼容。`instructions` 内用 `## Policy` / `## Workflow` / `## Output` 三段，空段自动省略。带 `agentId` 的会话用预设的 identity/persona/instructions，未绑定的会话用主档。例如：

```json
{
  "identity": "You are a coding agent.",
  "persona": "Be direct and concise.",
  "instructions": "Read before editing. Report tool failures."
}
```

主档写入走 `agent.upsert`（省略 id），保留其余字段；主档缺失时从 `assets/agent/config.json` 物化一次。

### UI 展示
- 布局树：`step* → agent-request? → (system-prompt? + user-input)`。
- `system-prompt` 用 `<details>` 折叠，summary 为「系统提示词」；有内容才渲染，旧会话没有 system 行则只显示 `user-input`。
- 只在 session 首轮的 step 0 显示一次；后续轮次的 agent-request 只有 `user-input`。实时由 `system-prompt` 事件插入（仅首轮发出），回放由 DB 的 system 行插入。

### plan 模式
plan 模式激活时，`core/index.js` 在**每一步请求**的 system 消息末尾追加
`core/loops/plan-mode.js` 的 `PLAN_POLICY`（不写库、不改变已存 system prompt）；
`exit_plan_mode` 批准后退出的下一步自动不再追加。页面上的「计划」按钮控制
session 级状态，状态目前只在内存里（页面刷新保留，app 重启重置）。
该机制仅属于 persisted / plan-mode 分支；bare 无 session、无 plan-mode。
