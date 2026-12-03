# Core 子域拆分方案

## 判据

根级 `core/*.js` 的定位是共享契约。判断一个根级模块是否该归位，看它入边的来源域数量：

- 两个及以上子域引用：真正的共享契约，留在根级。
- 单一子域引用：未归位的子域实现，归入该子域。
- 仅组合根 `core/index.js` 引用：组合装配细节，留在根级。

## 保持在根级

| 模块 | 引用来源 | 理由 |
|---|---|---|
| `schema.js` | control-plane / rpc / tools | 跨三个子域的类型契约 |
| `compaction.js` | config / loops / storage / context | 跨四个域的压缩入口 |
| `translation.js` | context / loops | 跨两个域的翻译能力 |
| `token-meter.js` | context / model | 跨两个域的 token 计量与锚点计算 |
| `message-shape.js` | context / 组合根 | 消息形状契约 |
| `turn-error.js` | loops（5 处） | loop 内统一错误类型 |
| `agent.js` | 组合根 | 运行时模块 |
| `subagent-runtime.js` | 组合根 | 运行时模块 |
| `lifecycle.js` | 组合根 | 组合装配细节 |
| `transport.js` | launcher | 端口选择器，受 `portDomains` 保护 |
| `index.js` | launcher | 组合根 |

## 批次 1：context 重组

把 `compaction-runner.js`（308 行）、`system-prompt.js`（378 行）、`token-anchor.js`（26 行）移入 `core/context/`。三者当前都只由 `core/context/index.js` 引用，改成本地相对路径即可。

它们的出边指向根级契约（`compaction.js`、`token-meter.js`、`message-shape.js`）与 `core/skills/`、`lib/`。根级模块在依赖规则中不算子域，迁移后仍合法。context 最终为 5 文件。

## 批次 2：model 重组

把 `response-process.js`（153 行）、`model-request.js`（47 行）、`stream-render.js`（15 行）移入 `core/model/`。`response-process.js` 的唯一入边来自 `core/model/index.js`，另外两个只由它引用，一并迁移。

`response-process.js` 的出边含 `core/memory/index.js`，走公共入口，迁移后无需改动。model 最终为 4 文件。

## 批次 3：policy 子域

新建 `core/policy/`，把 `permissions.js`（98 行）、`fs-policy.js`（231 行）、`capabilities.js`（302 行）整体移入，以 `policy/index.js` 为唯一公共入口。三个模块共同构成权限与能力面：策略判定、路径规则、工具能力 facade。

需要更新的引用：`core/index.js` 对 `capabilities.js` 与 `permissions.js` 的装配；`core/loops/nodes/tool-execute/run.js` 与 `turn-start/run.js` 对 `fs-policy.js`、`permissions.js`、`capabilities.js` 的引用，统一改为 `core/policy/index.js`。

`capabilities.js` 是 tools 经 `exec.capabilities` 获取句柄的 facade。迁移后由组合根从 `policy/index.js` 取出并注入，不得让 tools 直接 import `core/policy/`。

## 批次 4：loops 归位

把 `executor-mode.js`（37 行）、`plan-mode.js`（32 行）移入 `core/loops/`。入边分别来自 `turn-start/run.js`、`model-call/run.js` 与 `pre-step/run.js`，改成本地相对路径。loops 最终为 34 文件。

## 验证

每批完成后依次执行：

1. `node scripts/graph/scan.js` — `unresolved=0`，架构规则零违规。
2. `node --test test/graph/arch-check.test.js` — 架构规则单测全过。
3. `pnpm test` — 全量测试。
4. 核对全图入边表，确认目标模块入边来源域符合本方案判据。

## 拆分时机指标

以下信号出现时，重复上述判据做下一轮归位：

- 根级模块入边来源域降到 1 个。
- 根级模块超过 200 行且概念独立。
- `cycles` 规则的白名单增长。
- 子域 `index.js` 的导出数量持续上升。
