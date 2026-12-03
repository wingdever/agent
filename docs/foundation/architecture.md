# core 模块构成

`core` 是 Agent 的后端核心。`core/index.js` 是唯一组合根，负责装配各子域并对外提供 `createCore`。

## 1. 子域构成

按职责分组：

| 职责 | 子域 |
|---|---|
| 会话与运行时 | `agent.js`、`subagent-runtime.js`、`loops/`、`jobs/`、`schedule/`、`goal/`、`interactions/` |
| 上下文与模型 | `context/`、`model/`、`memory/`、`compaction.js`、`translation.js`、`token-meter.js` |
| 工具与权限 | `tools/`、`policy/`、`mcp/`、`skills/` |
| 协议与接入 | `a2a/`、`acp/`、`transports/`、`router/`、`rpc/`、`network/` |
| 支撑 | `storage/`、`config/`、`control-plane/`、`flow/`、`workflow/`、`team/`、`browser/`、`lsp/`、`snapshots/`、`user-input/` |

## 2. 装配关系

组合根按依赖顺序装配：config → storage → tools → context → agent → 扩展服务。扩展服务包括 subagent、router、workflow、jobs、schedule、a2a、browser、flow、snapshots、rpc、goal。

组合根是终点：core 内任何模块不得反向 import `core/index.js`；子域之间只经 `<domain>/index.js` 互访；根级模块访问子域同样经 `<domain>/index.js`。`transports/` 是端口子域，只由 `core/transport.js` 选取。tools 只经 `exec.capabilities` 拿权限面句柄，不直接 import `policy/`。

## 3. 边界规则

- 子域跨访只走 `<domain>/index.js`。
- 根级模块访问子域也走 `<domain>/index.js`。
- `core/index.js` 是唯一组合根，不可被 core 内反向 import。
- `transports/` 只由 `core/transport.js` 选取。
- tools 只经 `exec.capabilities` 拿权限面句柄。
