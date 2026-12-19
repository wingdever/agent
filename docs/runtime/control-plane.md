# 控制面（Control Plane）当前形状

本页记录已落地的实现，设计取舍与后续规划见 [`../path/control-plane.md`](../path/control-plane.md)。

## 1. 入口与命令目录

`ControlPlane` 是唯一管理入口，`RpcRegistry` 是它的 RPC adapter：

```text
UI / HTTP / Agent tool
        |
  RpcRegistry.handle
        |
  ControlPlane.invoke
  authorize -> confirmation -> execute -> audit
        |
  domain handler
```

- 命令元数据由 `rpc.define()` 声明，缺 `kind / scopes / expose` 在 strict 模式下启动失败。
- 当前 strict 注册 94 条命令、14 个域；策略表在 `core/control-plane/policy.js`。
- `control.catalog / describe / history / confirm` 是控制面自身的 4 条命令，其中 `confirm` 仅 UI 可调用。

## 2. actor 与 scope

- `UI_ACTOR`：`{ kind:"ui", id:"local-ui", scopes:["*"] }`。
- `service` actor：`{ kind:"service", id:"local-service", scopes:["host.session","host.chat","host.interaction"] }`，只用于 ACP bridge 等外部协议适配器。
- main Agent：`actorForAgent({ kind, sessionId, profileId })` 只在 `kind !== "subagent"` 且 `profileId === "main"` 时给 main scopes。
- 子 Agent 默认空 scopes；调用控制面命令会在 handler 前被拒绝。
- 命令的 `scopes` 必须被 actor scopes 完全覆盖，且 `expose[actor.kind] === true`。
- 已配对的远程设备：`{ kind:"ui", id:"remote:<指纹>", scopes:["*"] }`，由远程监听按客户端证书派生，见 `remote-access.md`。
- actor 由传输层或 session 派生，不从工具参数或 RPC params 读取。

## 3. 确认协议

- `confirmation !== "none"` 的命令，无确认凭证时返回 `confirmation_required` 与服务端签发的 `confirmationId`，不执行 handler。
- challenge 5 分钟 TTL、一次性、绑定 `actor.kind + actor.id`、命令名和参数 hash。
- `dryRun` 返回 `preview`，高风险命令同时附带新的 challenge；preview 不执行写操作。
- `control.confirm` 只暴露给 UI；`control_invoke` 工具收到 challenge 后走 `interaction.approval`，用户批准后再消费 challenge。
- 首版没有独立的 reauth 凭证，`reauth` 暂等同 explicit challenge + 用户批准。

## 4. 审计

- 表 `control_audit`，仓库 `core/storage/repositories/control.js`。
- 记录 actor、session/profile、命令、kind/risk、脱敏参数、状态、错误、结果摘要和 confirmation id。
- `core/control-plane/redact.js` 递归脱敏 `apiKey/token/password/secret/authorization/cookie/headers`。
- 审计写入失败只 warn，不把已经完成的操作变成失败。

## 5. 工具面

- `tools/control/` 提供 `control_list`、`control_describe`、`control_history`、`control_invoke`。
- `control.read` 暴露 catalog/describe/history；`control.manage` 额外暴露 invoke/confirm。
- actor 由 `core/policy/index.js` 的 `controlGrant` 从 `agent.kind / runtime.sessionId / agent.profile.id` 派生。
- `agent.upsert` 的四个 profile 文件改为临时目录写入 + rename 交换，失败时回滚旧目录。

## 6. 已知缺口

- UI 已接入通用确认：`ui/web/api.js` 收到 `confirmation_required` 后弹一次确认并调用 `control.confirm`。
- 新增「控制面」页：`ui/web/control-ui.js` 从 `control.catalog` 渲染域/命令/schema，可直接执行任意可见命令；现有业务表单尚未全部改为由 catalog 动态生成。
- G4 文本闭环的契约层已跑通：建 Profile、绑通道、改模型、写权限、建定时、派 Task、读 Task、读报告。真实 UI 全链路和实际 worker 报告生成仍未验收。
- `/api/call` 已有传输门禁：未配置 UI token 时只接受 loopback，配置 `AGENT_API_TOKEN` 后必须携带 Bearer 或 `X-Agent-Token`；配置 `AGENT_SERVICE_TOKEN` 后，`X-Agent-Service-Token` 映射为 service actor，只可见 `host.*`。远程访问不走令牌：独立的 HTTPS 监听按客户端证书公钥认证（`remote-access.md`）；远程 scoped token 仍未开放。
- `exec.agent` 仍暴露完整 Agent 实例及 `shared` 服务，`requires` 不是完整权限边界。
- 全量 `npm run verify` 当前为 748 tests / 745 pass / 3 skipped / 0 fail；架构扫描 15 条规则 clean。
