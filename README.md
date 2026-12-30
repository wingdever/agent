# Micro Agent

> 一个本地优先、可扩展的个人 AI Agent Harness：用同一套 core 驱动多种入口，把 loop、tools、transport、UI、subagent 和渠道做成可替换的工程模块。

![status](https://img.shields.io/badge/status-development-orange)
![license](https://img.shields.io/badge/license-GPL--3.0-blue)
![loop](https://img.shields.io/badge/loop-node--graph-informational)

[快速开始](#快速开始) · [现在能做什么](#现在能做什么) · [架构](#架构) · [配置](#配置) · [文档](#文档) · [Roadmap](ledger/roadmap.md)

## 为什么做这个

这不是一个“把功能堆满”的 Agent，而是一个用来把 Agent harness 讲清楚的工程样本：

- **一套 core，多种入口**：桌面 UI、HTTP/IPC、ACP、A2A、IM channels 共用同一个 AgentRuntime。
- **可替换，而不是可拼接**：loop 引擎、工具、transport、UI、skills、providers 都有明确的注册与替换边界。
- **可观察**：观测不是后加的功能，而是模块设计的基本要求；轨迹、用量、成本、延迟默认进入模块设计。
- **安全边界明确**：不实现 sandbox，Agent 直接操作真实系统；权限门控是唯一的安全边界，宿主环境是最终兜底。

项目仍在开发中：会调整 schema、配置格式和模块边界，旧会话数据不保证迁移。

## 现在能做什么

| 能力 | 当前形态 |
|---|---|
| 会话运行时 | 持久会话、轮次/步骤事件、上下文压缩、token 锚点、Profile snapshot；完整断点恢复仍在 M1 |
| Agent loop | `node-graph` 是唯一生产引擎，按 `bare` / `persisted` profile；`linear` 已删除 |
| 工具系统 | 可插拔工具包；持久 `bash`（PTY/pipe）、文件、检索、MCP、终端面板 |
| 多 Agent | subagent spawn/fork、workflow、子会话唤醒与结算回灌 |
| 外部接入 | ACP bridge、A2A server、HTTP/IPC transport、Feishu / QQ / 云湖 channels |
| 配置与 Profile | `agent/` 通用基座 + `agents/<id>/` 具体 Profile；主 Agent 为 `agents/main/` |
| 可扩展性 | skills、providers、hooks/loops、模块注册表、UI 替换 |

更细的能力清单见 [`docs/path/feature_list.json`](docs/path/feature_list.json)（按域源文件在 `docs/path/features/`，聚合文件由 `npm run features` 生成）。

## 快速开始

### 环境

- Node.js 22+
- pnpm（版本以 `package.json` 的 `packageManager` 为准）
- Linux 下安装 `node-pty` 需要 `python3`、`make`、`g++`

```bash
corepack enable
pnpm install
pnpm start
```

`pnpm start` 启动默认 Electron UI 与 HTTP transport。首次启动会读取 `user/` 下的配置；`user/` 与 `agents/` 是本地配置，不随仓库提交。

Windows 便携桌面版：`pnpm run dist:win` 生成 `dist\Agent-0.1.0-win-x64.zip`；详见 [`docs/usage/windows-desktop.md`](docs/usage/windows-desktop.md)。

### 常用命令

| 命令 | 作用 |
|---|---|
| `pnpm start` | 启动 Electron UI + 默认 transport |
| `pnpm test` | 运行全量 Node test |
| `pnpm run graph` | 扫描模块依赖图并校验架构规则 |
| `pnpm channel` | 启动 channel runner |
| `pnpm acp` / `pnpm acp:bridge` | 启动 ACP bridge；连接已运行的 host，不创建 core |
| `pnpm a2a` | 启动 A2A server |

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENT_UI` | `electron` | UI 实现；当前注册 Electron |
| `AGENT_TRANSPORT` | `http` | core 与 UI 的通信方式：`http` / `ipc` |
| `AGENT_LOOP_ENGINE` | 已移除 | 生产只保留 `node-graph`；`linear` 已删除，旧名称回落 `node-graph` |
| `AGENT_TOOL_PROVIDER_BASH` | `persistent` | `bash` 槽位 provider：`persistent` / `foreground` |
| `AGENT_BASH_TERMINAL_BACKEND` | `pty` | 持久 bash 后端：`pty` / `pipe`；`node-pty` 加载失败时自动回落 `pipe` |

## 架构

```mermaid
flowchart LR
    UI["Electron / Web"] --> T["transport (http / ipc)"]
    T --> RPC["RPC registry"]
    RPC --> A["AgentRuntime"]
    A --> L["node-graph loop"]
    A --> TL["tool registry / executor"]
    A --> S["subagent runtime"]
    A --> DB[("session store")]
    TL --> P["permission gate"]
```

三层职责：

- **core**：AgentRuntime、loop、context、工具执行、存储、subagent、协议接入。
- **transport**：core 与 UI 的边界；http 默认，ipc 可选。
- **UI / clients**：只渲染与交互，不持有业务逻辑；Electron 是默认实现。

```text
agent/
├── launcher.js              # 选择 UI + 启动 transport
├── core/                    # AgentRuntime、loops、tools、storage、RPC、ACP/A2A
├── lib/                     # 与宿主无关的共享设施
├── tools/                   # 可插拔工具包（<pack>/<tool>）
├── channels/                # Feishu / QQ / 云湖等入口
├── providers/               # 模型 provider
├── ui/                      # electron + web renderer
├── agent/                   # 通用 Agent 基座（base profile）
├── agents/                  # 具体 Profile；main 在 agents/main/
├── assets/                  # Profile / 配置模板
├── docs/                    # 文档树，入口 docs/README.md
└── scripts/                 # 依赖图与架构扫描
```

### 关键设计点

- **Profile 同构**：主 Agent、bot、子 Agent 共用一套 Profile 解析/应用/恢复规则；主 Agent 不是特殊实例。
- **Session snapshot**：会话首次解析后冻结 Profile 基线，重启、唤醒和续跑都从 snapshot 恢复。
- **Hooks 归 Profile**：子 Agent 默认不继承父 hooks、不继承翻译；翻译 hooks 显式写在 `translator` 预设（`agents/translator/loops.json`），默认关闭，主智能不挂载。
- **权限只在执行面生效**：Profile 决定“申请什么”，`user/permissions.json` / `fs-policy.json` 决定“最终批不批”。

## 生态

本项目是 agent 生态的核心与集成中心，rag（检索引擎）与 kb-tree（结构化知识库）作为独立仓库通过 MCP 对接，skills-hub（技能库）提供技能真值源，netseeker（信息抓取）为规划接入。生态成员、分工与连接关系见 agent-specs 的 [`ECOSYSTEM.md`](../agent-specs/ECOSYSTEM.md)，生态的愿景与价值观见 [people-intelligence](../people-intelligence/README.md)。

## 配置

主要配置文件在 `user/`（不随仓库提交）：

- `settings.json`：当前 provider/model/effort/stream 等运行设置
- `providers.json`：模型 provider 的 base URL、模型列表与密钥
- `permissions.json`：工具级 `allow / ask / deny`
- `fs-policy.json`：文件路径规则
- `bash-policy.json`：bash 命令策略
- `mcp.json`：外部 MCP server

Profile 配置在 `agent/` 与 `agents/`：

- `agent/`：通用基座，不是可寻址 Agent
- `agents/main/`：主 Agent Profile
- `agents/<id>/`：bot / 自定义 Agent Profile

一个 Profile 的文件结构：

```text
config.json          # identity / persona / provider / model / effort / translate 等
instructions.md      # Policy / Workflow / Output 分段说明
tools.json           # 工具白名单
loops.json           # 该 Profile 的 hooks
```

## 安全边界

本项目的 Agent **直接操作真实系统**，不实现 sandbox。安全边界是权限门控：

- 工具执行前按 `allow / ask / deny` 解析并拦截；
- 文件写入受 `fs-policy.json` 约束；
- 宿主操作系统与运行环境是最终兜底。

这意味着它适合“自己的机器 / 自己的服务”，不适合直接暴露给不可信用户。详见 [`docs/tools/shell/bash.md`](docs/tools/shell/bash.md) 的“范围声明”。

## 文档

文档树的入口是 [`docs/README.md`](docs/README.md)。常用入口：

- [运行时行为](docs/runtime/behavior.md)
- [Agent Profile 同构设计](docs/agents/agent-profile-isomorphism.md)
- [工具系统](docs/tools/tools.md)
- [并行开发约定](docs/path/distributed-dev.md)
- [Lane 与写区](docs/path/owners.md)
- [契约状态](docs/path/contracts.md)
- [任务包模板](docs/path/tasks/TEMPLATE.md)
- [Roadmap](ledger/roadmap.md)

## Roadmap

主线按“最小可用 → 工具 → 工作流 → 角色 → 自治 → 团队 → 集群 → 服务化 → 移动远程控制 → 分布式 → 多用户 → 评测 → 健壮性”推进。

当前主线包含 **M7.6 remote-control**：mobile-agent Android 客户端，作为现有 Agent 的移动控制面，直接复用 session/stream 事件，不复制 runtime。

## Contributing

这是一个个人开发项目，优先保证设计自洽与可讲清楚。提交前请先读 [`AGENTS.md`](AGENTS.md)，尤其是：

- 先讨论需求与方案，再实现；
- 工具直接操作真实系统，不引入 sandbox；
- 开发期数据库/旧会话不做迁移兼容。

## License

GNU General Public License v3.0 — see [`LICENSE`](LICENSE).
