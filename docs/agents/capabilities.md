# 工具权限面（tool grants）

> 术语对照见 [`../glossary.md`](../glossary.md)。本页只讲权限声明与装配，不涉及工具包分组。

## 1 目的

工具是可替换插槽：新建 `tools/<pack>/<tool>/` 放入 `registry.json` 与 `run.js` 即被加载；包目录是第一层，工具目录是第二层。工具不能直接依赖 `core/`，它与业务功能之间只经 `exec` 交互。工具权限面把「`exec` 上有什么」从逐工具手写的字段，变成按声明装配的权限 facade 表。

新增一个需要业务权限的工具，只做两件事：在 `registry.json` 声明所需权限标签，在 `run.js` 里从 `exec.capabilities` 取。装配节点不改。

> 实现状态（2026-11-29）：68 个注册工具全部走严格 `exec`。工具只拿到基础执行字段与
> `requires` 声明的 facade；声明空数组的工具拿到空权限表，同样没有服务句柄。

## 2 标签

权限标签形如 `<domain>.<verb>`，与 RPC 命令名同一套点分风格。当前登记：

| 标签 | 语义 |
|---|---|
| `goal.manage` | 目标状态机读写 |
| `plan.mode` | 计划态读写 |
| `delegation.spawn` | 从主会话派生零上下文子代理 |
| `delegation.fork` | 派生继承历史的子代理 |
| `delegation.send` | 向树内 agent 投递消息 |
| `delegation.interrupt` | 中止后代当前轮次 |
| `delegation.list` | 列出 subagent 树 |
| `delegation.wait` | 等待下一个 step 的输入 |
| `workflow.run` | 启动编排脚本并上报进度 |
| `background.job` | 列出、读取、等待、终止后台任务与用户任务 |
| `terminal.manage` | 打开、读写、发送信号与关闭终端 |
| `team.manage` | 团队任务板读写 |
| `schedule.manage` | 定时任务读写 |
| `browser.control` | 浏览器导航、操作与快照 |
| `lsp.query` | LSP 查询 |
| `a2a.call` | 调用远端 A2A agent |
| `router.dispatch` | 向外部 router worker 派工、续派与关闭 Task |
| `interaction.approval` | 请求工具审批 |
| `interaction.question` | 向用户提问 |
| `interaction.plan` | 计划态判定与提交审阅 |
| `interaction.user-job` | 派发并管理用户任务 |
| `code.run` | 运行代码执行器 |
| `slot.proxy` | 按实例 id 访问 proxy 运行槽位 |
| `slot.channel` | 访问 channel manager 运行槽位 |
| `control.read` | 读取控制面目录、命令 schema 与审计 |
| `control.manage` | 执行控制面命令与消费确认 |

标签是权限名，不是服务名：工具不据标签推断服务对象的内部形状。`slot.*` 是运行槽位的显式授权，不与业务权限混用。

## 3 声明

工具在 `registry.json` 里用 `requires` 列出所需权限标签：

```json
{
  "name": "send_message",
  "requires": ["delegation.send"],
  "parameters": { "...": "..." },
  "entry": "run.js"
}
```

空数组或省略表示不需要任何业务权限，工具只做纯计算或纯文件操作。声明了未注册的标签，装配时直接报错，不会回退到完整 `exec`。

## 4 登记

权限标签由 `core/capabilities.js` 的适配器表 `TOOL_GRANT_ADAPTERS` 登记。适配器从 `services` 与本次执行的 `runtime` 取所需方法，包成只读 facade。

- 标签与服务方法的映射在同一处维护，新增权限不改任何全局表。
- 一个标签只由一个适配器提供；重复声明在启动时报错。
- 部署缺少某个服务时，多数标签返回 `null`，工具按“权限不可用”处理；`goal.manage` 保留不可用 facade，调用时明确报错。
- 权限 facade 表是只读快照，轮次之间不变。

## 5 exec 形状

装配节点按 `requires` 从权限表取出子集，构造：

```
exec = {
  cwd,
  sessionId,
  callId,
  toolName,
  tool,                  // 调用方工具对象，供读 toolpack 配置
  agent,                 // 调用方 agent 实例（光标 agent），供需要身份的工具使用
  deferContext,
  capabilities: { <tag>: facade },
}
```

工具只经 `exec.capabilities[tag]` 访问获授权限。`exec.capabilities` 不再承载 proxy/channel 槽位；槽位走 `slot.proxy` / `slot.channel`。

`control.read` / `control.manage` 的 actor 由服务端从 `agent.kind`、`runtime.sessionId` 和 `agent.profile.id` 派生，工具参数里没有 actor，也不能伪造。

## 6 边界判据

- `tools/` 目录下的代码不得 `require` `core/` 下的任何模块。
- 工具的 `run(args, exec)` 里不出现 core 服务的类型名，只出现权限标签。
- 新增工具不需要修改 `core/loops/nodes/tool-execute/`。
- 需要按会话寻址状态的工具（plan 态、todo 投影）只经 `exec.agent` 读写实例，不在模块或 `exec` 上另立按 sessionId 的状态表。
- 权限标签的新增意味着服务侧新增适配器，不是节点侧新增字段。

边界由三部分保护：

- 架构扫描保证 `tools/` 对 `core/` 的静态依赖为零；
- `registry-check` 校验 `requires` 的数组形状与标签格式；
- 严格 `exec` 的字段集合由 `core/loops/nodes/tool-execute/run.js` 的单一装配点决定，工具拿不到未声明的服务字段。

所有注册工具都走严格路径；`requires` 为空也会得到只含基础字段的 `exec`。`tool` 为空只是内部兜底，不面向注册工具。

注意：`exec.agent` 仍是按会话寻址的 Agent 实例，其 `shared` 字段挂着 store 等服务，因此 `requires` 不是完整的权限边界。控制面工具已把 actor 派生收在服务端，但这不改变 `exec.agent` 仍是权限面逃生口这一事实；后续缩小 `shared` 暴露面时再移除。
