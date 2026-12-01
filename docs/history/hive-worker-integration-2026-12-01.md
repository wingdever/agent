# Hive 外部 Agent 作为 Worker 的已验证方案

> 外部资料调查，不是本项目的当前契约。对象是 `hivecommons/hive`（branch `v5`，HEAD `c98fa2a`），本地 clone 在 `reference/hive`。`reference/` 被 `.gitignore` 忽略，因此这份 clone 不会进入版本库。

## 1 结论

Hive 没有提供“任意 Agent 通用接入协议”。它验证出来的是另一条更现实的路径：

**把外部 Agent 当成一个带独立认证的 CLI 进程，用后端适配器启动，用终端/无头命令派工，用任务租约和产物证据收口；同时用支持分级和 allowlist 把“能跑”与“已验证”分开。**

这套方案里最值得抄的不是某个 Agent 的启动参数，而是四个边界：

1. **治理面与执行面分离。** Hive 管队列、权限、审计、review；Agent 自己带模型和凭据。
2. **后端适配器，不是统一协议。** 每个 CLI 一个 launch recipe；差异被显式建模，而不是被抽象掉。
3. **完成声明只是 claim，证据才算完成。** stdout 说“done”不算，PR/commit/文件/可验证引用才算。
4. **支持分级。** `T1 已验证无头`、`T2 有隔离下限`、`T3 实验性无隔离`；默认只放行已验证集合。

## 2 Hive 的实际接入链路

### 2.1 进程模型

- 每个 Agent 是一个 tmux session：`hive-<agent>`，可选 per-agent OS user 做 UID 隔离。
- Go manager 负责启动 CLI、探活、重启、输入投递、输出捕获。
- Governor 根据 GitHub issue/PR 队列深度计算每个 Agent 的 cadence，把 work order 作为 **kick** 输入到 CLI prompt。
- Agent 在同一个 session 里连续工作；需要清上下文时，kick 前发 `/clear`。

关键代码：

- `src/crux/agent/manager.go`：Agent 生命周期与 tmux。
- `src/crux/agent/manager_launch.go`：按 backend 组装启动命令。
- `src/crux/agent/manager_kick.go`：`SendKick` / `deliverKickLocked`，处理输入就绪、权限弹窗、consent screen、分块输入。

这是一个**终端驱动**模型，不是 JSON-RPC 模型。它已被真实运行验证，但代价是大量 per-CLI 兼容逻辑：Codex 在空 prompt 按 Ctrl+C 会退出，所以只能 Ctrl+U；Claude 的 permission dialog 要在原地回答；不同 CLI 的 ready 标记不同。

### 2.2 后端适配器

后端差异集中在一张表和一个 switch：

- `config/backends.conf`：`KNOWN_BACKENDS`、`backend_binary`、`backend_perm_flag`、local 隔离参数、unconfined 逃生阀。
- `manager_launch.go`：`claude`、`copilot`、`codex`、`goose`、`agy`、`pi`、`omp`、`opencode` 等各自拼 argv。
- `docs/backend-setup.md`：每个后端的安装、认证、凭据路径、模型/effort、权限、sandbox、headless 状态。

适配器至少覆盖这些维度：

| 维度 | 例子 |
|---|---|
| 二进制 | `claude`、`codex`、`copilot`、`goose`、`muse` |
| 认证 | Claude 登录、Codex `CODEX_HOME/auth.json`、Copilot device flow、API key |
| 无头调用 | `claude -p`、`codex exec`、`goose run -s`、`muse exec` |
| 交互调用 | tmux 常驻 TUI，kick 输入 prompt |
| 权限开关 | `--dangerously-skip-permissions`、`--allow-all`、`--auto` |
| 隔离 | 原生 sandbox、container、deny-list、完全无隔离 |
| 模型/effort | 各自 flag 或 config key，不能统一假设 |

结论：**新增一个 Agent 不是加一条 `command`，而是补一张完整的能力与风险表。**

### 2.3 任务生命周期与租约

Contributor relay 这条路径把远程 worker 的协议跑得最完整：

1. relay 用 registration token 连 `wss://.../api/contribute/ws`。
2. hub 下发 `task_assign`，带 issue、repo、短期 GitHub token。
3. relay 准备 checkout、注入 token、驱动 CLI。
4. 每 30 秒 heartbeat，每 2 分钟 progress。
5. 30 分钟无进展放弃任务；4 小时绝对上限。
6. 任务 GitHub token 55 分钟有效，hub 在到期前重签。
7. 完成/失败/撤销都带 `task_id` 和 generation；旧 assignment 的迟到结果被 fence 拒绝。

这套 lease/claim/fence 解决的是外部 worker 的典型问题：worker 可能卡死、掉线、重复上报、拿着过期任务继续写。

### 2.4 完成契约：声明不等于事实

Hive 要求 Agent 在最后单独打印一行：

```text
HIVE_VERDICT: complete
HIVE_VERDICT: no_work_needed — <reason>
HIVE_VERDICT: blocked — <what it is waiting on>
HIVE_VERDICT: wrong_base — <branch>
```

但 hub 不直接相信这行文本：

- `complete` 声称开了 PR，必须能通过 GitHub 验证到该任务 repo 的 PR；否则 relay 会追问一次，仍无 PR 就按 evidence-less 处理。
- `no_work_needed` 引用的已合并 PR/commit 要通过 GitHub 验证；验证不了就只算普通完成，不算“已解决”。
- `blocked` 要区分“仓库外部依赖”与“worker 自己的环境坏了”；后者按 `failure_kind: environment` 上报，不算任务失败。
- 只有 exit code 的 headless 完成，和 `chrome_idle` 兜底完成，会被单独统计；`idle_complete` 在 smoke 里直接算失败。

一句话：**Agent 的输出是待验证的 claim；完成状态由可核验证据决定。**

### 2.5 分层权限

Hive 对 Agent 的约束是三层独立防线，按同一个 per-agent mode 计算：

1. **CLI 工具 deny**：启动时注入 `--deny-tool` / `--disallowed-tools`。
2. **短期最小权限凭据**：每个 Agent 一个 GitHub App token，按信任层级限定 scope，0600、per-UID。
3. **MITM 网络代理**：按 `(method, path)` 映射最低 mode，越权写返回 `403 X-Hive-Proxy-Blocked`，并有 repo allowlist。

这三层的关键不是“有一个 sandbox”，而是**任何一层出 bug，下一层还能挡住**。对当前项目最有参考价值的是第 2、3 层：即使 worker 在本机 bypass 运行，也不应该拿到长期、全仓的写权限。

## 3 “已验证”到底验证了什么

Hive 把后端分成三级，并按 launch path 分别定级：

| 级别 | 含义 | 当前后端 |
|---|---|---|
| **T1 core / headless-pod** | 能在无 TTY 的全新 pod 里，用 staged/env 凭据无人值守跑完 | `claude`、`litellm`、`copilot`、`codex`、`goose` |
| **T2 supported / confined** | 本机路径至少有一个 Hive 能接上的隔离下限：OS sandbox 或 host-state deny-list | `claude`/`litellm`、`codex`、`copilot`、`muse`（sandboxed）；`opencode`（deny-listed） |
| **T3 experimental / unconfined** | 没有 Hive 能接上的隔离；本机默认拒绝启动，必须显式逃生阀 | `goose`（本机路径）、`agy`、`bob`、`pi`、`aider`、`kilo`、`omp`、`openhands`、`omnigent` |

注意 `goose`：pod 路径是 T1，本机路径是 T3。级别是 **per launch path**，不是 per 产品。

被排除出 headless K8s allowlist 的后端：`agy`、`opencode`、`kilo`、`muse`、`omp`、`openhands`、`omnigent`。原因不是“代码没写完”，而是：

- 凭据无法在全新 pod 里无人值守完成认证；
- 或没有可验证的无头一次性调用/退出语义；
- 或没有 OS 级隔离，且没有 Hive 能接上的 deny-list。

这正是“支持列表”和“已验证列表”必须分开的原因。

### 3.1 新后端的验收门槛

`src/docs/backend-support-tiers.md` 把“已验证”写成了可执行清单：

所有级别共同要求：

1. shell 与 Go 的后端列表一致，并有 parity test。
2. 声明本机隔离 posture：sandboxed / denylisted / refusal-gated，且与实现一致。
3. 证明安全 flag 会被 CLI 真正执行：传非法值必须非零退出，不能“接受但忽略”。
4. 诚实的凭据探测：`--version` 成功不等于能认证。
5. 文档写清认证、凭据路径、headless 状态、逃生阀。
6. 镜像安装要固定版本 + per-arch SHA256。
7. changelog。

T2 追加：隔离下限要实际接上并有矩阵测试。  
T1 追加：无人值守凭据故事要在全新 pod 里端到端验证。

### 3.2 持续验证：backend smoke

`src/docs/backend-smoke.md` 的三层测试很值得直接借用：

- **Keyless drift**：后端表、版本 pin 是否一致。
- **Stub wire-contract**：用一个假 CLI 跑完整 relay↔hub 流程，验证 handshake、task_assign、verdict 解析、失败形状，零 API 消耗。
- **Live per-backend**：真实 CLI + 真实凭据，分别跑 headless 和 interactive，断言 `completion_signal == "verdict"`；`chrome_idle` 兜底完成算失败。

它还记录了首次全量跑抓到的真实 bug：Claude 的 `●` verdict 字形解析不到、headless Codex stdin 挂起、Codex 在非 git workspace 拒绝启动。这些都不是单元测试能发现的。

## 4 对照当前项目

当前项目已经有的，和 Hive 对得上：

| 能力 | 当前项目 | Hive 对应 |
|---|---|---|
| 外部 worker 进程隔离 | `lib/worker-service` 每实例一个 bridge 进程 | 每 Agent 一个 tmux session |
| 协议适配 | ACP JSON-RPC，持久 session | CLI argv + tmux；contributor 用 WS |
| 认证 | bridge bearer token、service actor scope | registration token + 短期 GitHub token |
| 任务状态 | Task / Assignment / Report | Task / lease / claim / fence |
| 取消 | `POST /assignments/:id/cancel` | `task_revoke` + generation bump |
| 结果回收 | ACP `stopReason` + 最终 assistant 文本 | verdict + PR/commit 验证 |
| 远程执行 | 已有 A2A service 的 claim/heartbeat/result | contributor relay 的 lease/heartbeat/result |

差距主要在四点：

1. **没有后端能力表。** `assets/router/workers/<type>.json` 只有 `command`、`args`、`env`；没有 headless 支持、认证探测、隔离 posture、tier。  
2. **完成判定太软。** Report 的 `ready` 来自 `stopReason == end_turn` 且有最终文本；这只能证明“Agent 说自己完成了”，不能证明产物存在。  
3. **worker bridge 缺租约与接管语义。** A2A 有完整 lease，但 router-worker 这条路径只有 assignmentId 和内存里的 `reported` 去重；没有 heartbeat / deadline / generation。重复 Report 能去重，但 bridge 重启后的任务归属、超时回收、旧结果接管没有显式规则。  
4. **权限边界不在本项目。** worker 以 `bypassPermissions` 运行，文档明确写“router 不实现沙箱，权限边界由 CodeBuddy 侧配置决定”。按 Hive 的分级，这属于 T3，而不是“已支持”。  

## 5 可落地的最小改造

不建议现在就把 Hive 的 tmux 驱动整套搬过来。当前项目的 ACP/JSON-RPC 路径比终端抓屏更可控，应该保留，只补 Hive 已经验证过的“外围契约”。

### P1：后端描述符与 allowlist

给 worker type 增加显式字段，而不是让任意 `command` 都算支持：

```jsonc
{
  "protocol": "acp",              // acp | cli-headless | cli-interactive
  "tier": "experimental",         // verified-headless | confined | experimental
  "headless": false,
  "confinement": "none",          // sandbox | denylist | container | none
  "authProbe": ["codebuddy", "--version"],
  "completion": "acp-stop-reason" // acp-stop-reason | sentinel+evidence
}
```

启动前按 `tier` 做 allowlist：默认只允许 `verified-headless` 和 `confined`；`experimental` 必须显式 opt-in。这样新增 Agent 是配置 + 验证，不是悄悄多一条命令。

### P2：Assignment 租约与 fencing

在 bridge 的 assignment 上补：

- `assignmentId` + `generation`；
- `leaseTtlMs`、`heartbeatAt`、`deadlineAt`；
- 超时自动 `cancel`，Report 标记 `failed/lease_expired`；
- router 只接受当前 generation 的 Report；旧 generation 的迟到结果丢弃。

这套在 A2A 已经跑通，可以复用同一套语义，不必新造。

### P3：完成证据

Report 增加 `artifacts`，至少包含：

```jsonc
{
  "status": "ready",
  "summary": "...",
  "artifacts": {
    "changedFiles": ["..."],
    "commit": "<sha>",
    "branch": "<name>",
    "prUrl": "<url>"
  }
}
```

router 侧做最低限度核验：文件是否存在、commit 是否在仓库、branch 是否指向该 commit、PR URL 是否属于目标任务 repo。没有产物时，`ready` 降级为 `blocked` 或 `evidence-less`，不能直接进验收。

对纯 ACP Agent，这等于把“最终文本”从完成依据降级为“完成声明”。

### P4：后端 smoke

先做 keyless 的 stub worker：假 ACP/CLI 进程跑完 dispatch → report → cancel → 超时 → 重连，断言 wire 形状。  
再对真实 CodeBuddy 做可选 live 测试，至少覆盖一次正常完成、一次取消、一次进程崩溃。  
这比给每个新 Agent 手写单元测试更能抓住“接入层坏了”。

## 6 不建议照搬的部分

- **不要做统一 Agent 协议抽象。** Hive 的结论恰恰是后端差异必须显式建模；强行统一会把认证、权限、完成语义都压成最低公分母。
- **不要把 tmux 抓屏当主路径。** 它是 Hive 为“只有 TUI 的 CLI”付的代价，不是首选。当前项目有 ACP，应优先用协议；只有遇到只能交互式运行的 CLI 才加 PTY driver。
- **不要因为“支持列表里有”就当成已验证。** Hive 自己把 `agy`、`kilo`、`muse`、`omnigent` 排除在 headless allowlist 外，就是反例。
- **不要先做沙箱再做接入。** 当前阶段可以先做 tier + allowlist + 证据核验；但一旦 worker 跨信任边界，凭据 scope 和网络出口必须先于“更多后端”落地。

## 7 直接可读的证据

在 `reference/hive` 下：

- `docs/backend-setup.md`：每个 CLI 后端的认证、隔离、headless 状态。
- `src/docs/backend-support-tiers.md`：T1/T2/T3 的验收门槛。
- `src/docs/backend-smoke.md`：live canary 与 `idle_complete` 失败判据。
- `src/docs/contributor-relay.md`：lease/claim/fence、完成契约、失败归因。
- `src/docs/architecture.md`：governor、kick、三层权限、ACMM、beads。
- `config/backends.conf`：后端表、权限 flag、隔离/逃生阀。
- `src/crux/agent/manager_launch.go`：真实 argv 组装。
- `src/crux/agent/manager_kick.go`：kick 投递与终端兼容逻辑。

另有一个同名项目 `aden-hive/hive`，是 queen agent + worker clone 的 colony runtime，不是“接入外部 Agent CLI”的路径；如果目标是比较 worker clone 模型，需要单独补 clone。
