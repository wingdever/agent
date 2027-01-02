# Channel 服务消费者

IM 通道运行在独立服务 `channel-service` 仓库里。本仓库不含任何通道驱动、平台凭据或实例配置，只发现服务实例并消费其 HTTP/SSE 接口。跨项目约定见 `docs/accounts/channels/channel-service-cutover.md`。

## 运行时分工

| 进程 | 持有 | 不持有 |
|---|---|---|
| channel-service | 平台连接、实例配置与凭据、历史库、实例锁、HTTP/SSE 服务 | agent、turn、工具、权限 |
| agent core | turn、工具、权限、会话绑定、agent 绑定 | 平台连接、实例配置、历史写入 |

服务通过 SSE 把入站消息推给 core，core 跑完 turn 后通过 `POST /proactive` 把回复和 ACK 送回服务。core 不写历史库，只在回放时以只读方式打开服务的 SQLite WAL 文件。

## 实例发现

实例配置的唯一真值是 channel-service 仓库根的 `channels.json`（被该仓库 `.gitignore` 挡住）。core 按约定知道该仓库位置：与 agent 仓库同级、名为 `channel-service`（可用 `CHANNEL_SERVICE_REPO` 覆盖）。

`lib/channel-service/mode.js` 的 `discoverConsumerTargets()` 从这份配置读 `{id, type, enabled, options.servicePort}`，为每个启用实例构造 loopback endpoint。实例 id 的环境变量名由 `channelEnv()` 生成：`CHANNEL_<ID>_SERVICE_ENDPOINT`（id 大写、非字母数字转 `_`）可覆盖 endpoint。

core 不读凭据；凭据只留在 channel-service 仓库。

通道页左侧栏顶部显示 service 连接状态（仓库路径、配置是否找到、已连接/总实例数），数据来自只读 RPC `channel.serviceInfo`。

## 端点

| 端点 | 方向 | 说明 |
|---|---|---|
| `GET /messages/subscribe` | 服务 → core | SSE，先发 snapshot 帧再发带 `eventId` 的消息帧；core 跳过 snapshot |
| `GET /interactions/subscribe` | 服务 → core | 按钮点击、卡片回调；仅在 `/health` 声明 `interactions` 时启用 |
| `GET /conversations?instanceId=X` | core → 服务 | 只读会话列表（conversationKey + count + lastAt） |
| `GET /history?instanceId=X&conversationKey=Y` | core → 服务 | 只读会话历史 |
| `POST /proactive` | core → 服务 | 主动发消息或 ACK；`{ok, sent, acked}` |
| `GET /health` | 任意 | `{status, features, deadLetters}` |

鉴权用 bearer token，取 `CHANNEL_SERVICE_TOKEN` 或 channel-service 仓库根的 `channels/service-token`（0600）。服务默认只绑 `127.0.0.1`。

## 数据根

channel-service 的数据根默认本仓库根（`packages/host` 上溯两级），`--data-dir` / `CHANNEL_SERVICE_DATA_DIR` 可覆盖。consumer 侧的会话绑定、去重与只读 history 路径都从它推导。`CHANNEL_SERVICE_DATA_DIR` 覆盖时两边一起变。

## 实例模式与绑定

每个实例有 `agent`（自动跑 turn）或 `manual`（手动对话测试）两种模式，存在 `user/channel-bindings.json`：

```json
{ "wing-bot": { "mode": "agent", "agent": "qq-bot", "connected": true }, "alice-qq": { "mode": "manual", "agent": null, "connected": false } }
```

旧格式 `{ "wing-bot": "qq-bot" }` 仍可读，等价于 `agent` 模式 + `connected: true`。缺省是 `agent` + 主 profile + 已连接。`connected: false` 是独立的连接开关（与 mode 正交）：该实例不建任何 listener，manual 的 UI 订阅也被禁用；通道页点「连接 service」才恢复。

- `agent` 模式：listener 收到消息后由 `profileFor(instanceId)` 选 profile 跑 turn，经 `/proactive` 自动回复。桌面 `launcher.js` 与云端 `host.js` 共用 `core/channel-consumer/index.js` 装配这套消费逻辑
- `manual` 模式：launcher 启动时只探测服务可达性、**不建会跑 turn 的 listener**；UI 打开会话时通过 `channel.subscribe`（streaming RPC）按需连接，收到消息即 ACK 防重放并推给通道页；人通过 `channel.send` 回复。通道页可列会话（`channel.conversations`）、读历史（`channel.history`）
- `channel.setMode` 切换模式，`channel.setAgent` 改绑定，`channel.setResponse` 设置响应门控，`channel.disconnect` / `channel.reconnect` 断开或连接服务（选择持久化到 `connected` 字段）。agent profile 定义始终在 agent 仓库，服务侧不知道这个概念

## 响应门控

是否由机器人回复一条已推送消息分两层判定，按实例配置在 `user/channel-bindings.json` 的 `response` 字段（`channel.setResponse` RPC 写入，读下一条消息即生效，无需重启）：

```json
{
  "alice-qq": {
    "mode": "agent",
    "agent": "qq-bot",
    "connected": true,
    "response": {
      "enabled": true,
      "requireQuestion": true,
      "requireAddressedToBot": true,
      "botNames": ["alice"],
      "semantic": { "provider": "xf-yun", "model": "spark-x2.6-4b", "timeoutMs": 8000, "onError": "deny", "maxContext": 6 }
    }
  }
}
```

- 硬门控：`requireAddressedToBot` 为真时，群聊消息必须 `mentioned: true` 才继续；私聊默认视为在问机器人。channel-service 的 `consumer.delivery.groupAtOnly` 与 `types` 是上一道同向硬过滤，负责不让未 @ 机器人的群消息进入 SSE。
- 语义门控：对通过硬门控的消息，用 `semantic.provider` / `semantic.model`（默认讯飞星火 `xf-yun` / `spark-x2.6-4b`，`reasoning_effort: "none"` 的便宜调用）结合最近上下文判断 `isQuestion` 与 `addressedToBot`，两者都满足才开 turn。`requireQuestion` / `requireAddressedToBot` 可分别关闭；两者都关时只跑硬门控、不调模型。无文本的消息直接不回复。
- 被拒的消息由 listener 直接向 `/proactive` 发 `status: "ack"` 并提交去重，不进入 turn；放行或拒绝都发 `channel-gate` 事件（含 `phase`、`stage`、`reason` 与判定布尔值）。
- 语义调用失败时按 `semantic.onError` 处理：`deny`（默认，失败不回复）或 `allow`（放行到主 turn）；规则本身非法时记录日志并放行，避免手改坏配置让通道静音。
- 清空规则用 `channel.setResponse` 传 `response: null`；硬门控与语义门控的配置分别由 channel-service admin API 与 agent RPC 管理。

## 会话与幂等

- 服务在 admission 阶段算好 `sessionId`，格式 `ch:<type>:<instanceId>:<conversationKey>`，随消息帧发给 core；core 的 session binder 只把它映射到 store 里的数字 session id，不重新实现命名算法
- core 侧去重用 commit 模式：只有完成的 turn 才把 `eventId` 落为「已见」，进程中断的事件可重放；这与服务侧「进入历史前」的 claim 去重是两层
- 回放时 core 以只读方式打开 `<service repo>/channels/history-<id>.db`，SQLite WAL 支持一写多读

## 运行前提

core 启动时对每个实例探测 `/health`，只有 `status === "running"` 才建立 SSE listener。连不上或未运行的实例标记为不可用（记录在 `core.channelServices` 的 `available` / `reason`），**不建 listener、不重试、不刷错误日志**。用户拉起对应 service 后，在通道页点「重新连接」触发 `channel.reconnect` RPC 重新探测并建立连接。通道服务由独立进程或 systemd 管理，core 不提供启动通道的入口。

## 验证

```bash
node --test test/channels/*.test.js test/channel-consumer/*.test.js
node --test test/core/rpc/channels.test.js test/tools/channels/channels-tool.test.js
node scripts/verify-channel-runtime.js
pnpm test
pnpm graph
```

`verify-channel-runtime.js` 在 fake HTTP 服务上验证消息与 ACK 的跨 HTTP/SSE 边界；`pnpm graph` 必须保持 `arch clean`。
