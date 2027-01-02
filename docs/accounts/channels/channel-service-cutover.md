# Channel service 跨项目约定

agent 与独立 `channel-service` 仓库之间的运行时契约与数据布局。代码映射与拆分历史见 `docs/history/MIGRATION-channel-service.md`；消费者视角见 `docs/accounts/channels/channel-service.md`。

## 仓库与数据根

两个仓库同级：`~/Projects/agent` 与 `~/Projects/channel-service`。core 用固定相对路径（`../channel-service`）解析服务仓库，可用 `CHANNEL_SERVICE_REPO` 覆盖。

channel-service 的数据根默认本仓库根，`--data-dir` / `CHANNEL_SERVICE_DATA_DIR` 可覆盖给容器部署。运行时文件落在仓库内、被该仓库 `.gitignore` 挡住：

```
<service repo>/channels.json                    实例配置（真值）
<service repo>/channels/history-<id>.db         热历史（保留 90 天）
<service repo>/channels/dedupe-<id>.json        去重状态
<service repo>/channels/run-<id>.lock           实例锁
<service repo>/channels/service-token           HTTP bearer token
<service repo>/archive/<type>/<id>/YYYY-MM.db   归档月份
```

agent 侧只读 `channels.json` 的 `{id, type, enabled, options.servicePort}`，不读凭据。会话绑定、去重与只读 history 路径从同一数据根推导。

## 实例发现

- 实例配置的唯一真值是 `<service repo>/channels.json`
- core 的 `discoverConsumerTargets()` 从它读启用实例，按 `servicePort` 在 loopback 上构造 endpoint
- `CHANNEL_<INSTANCE_ID>_SERVICE_ENDPOINT`（id 大写、非字母数字转 `_`）可覆盖 endpoint
- agent 侧没有实例配置文件；新增/停用实例只改服务仓库的 `channels.json`

## 历史库

- 路径 `<service repo>/channels/history-<instanceId>.db`，core 以只读方式打开，SQLite WAL 支持一写多读
- 表结构变更必须两个仓库同步提交，没有运行时版本握手
- inbound payload 由服务侧 admission 注入 `sessionId` 后写库，回放与实时消息得到同一个绑定 key；改动这条链路要同时验证回放

## SSE 消息

- `GET /messages/subscribe` 的帧携带 `sessionId`，格式 `ch:<type>:<instanceId>:<conversationKey>`，由服务算好；core 直接读该字段绑定会话，不自己实现命名算法
- `POST /proactive` 接受 `instanceId`、`conversationKey`、`text`、`status`、`ackEventId` 与卡片事件
- `GET /health` 返回 `features` 与 `deadLetters`；`interactions` 出现时才启用交互订阅
- 哪些消息主动推给 agent 由 service 侧每实例的 `options.delivery` 决定（总开关/会话名单/群聊 @ 过滤/消息类型）；缺省只推群聊 @ 消息与文本，纯附件不推；未推的消息仍写 history，agent 可用 `/history` 主动读

## Agent 绑定

- 通道实例的模式、profile 绑定与响应门控由 agent 侧决定，存 `user/channel-bindings.json`：`{instanceId: {mode: "agent"|"manual", agent?: profileId, response?: object}}`（旧字符串格式仍可读）
- `agent` 模式跑 turn；`manual` 模式只把消息推给通道页、收到即 ACK、由人手动回复
- `profileFor()` 读绑定；`channel.setMode` / `channel.setAgent` 写它
- agent profile 定义始终在 agent 仓库，服务侧不知道这个概念

## 数据迁移

旧的 `agent/data/channels/` 下若有 history / dedupe / token，迁到服务仓库根。`run-*.lock` 不带过去，旧进程持有会误判占用。凭据从旧 `user/channels.json` 合入服务仓库的 `channels.json`（该仓库已 gitignore 此文件）。

```bash
cd /home/wing/Projects/channel-service
cp config/channels.example.json channels.json   # 然后填入各实例凭据
# 历史数据（若存在）
mkdir -p channels
cp /home/wing/Projects/agent/data/channels/history-*.db \
   /home/wing/Projects/agent/data/channels/dedupe-*.json \
   /home/wing/Projects/agent/data/channels/service-token channels/
```
