# 通道消费：连接与存储

## 目标

agent 对一个通道实例的使用分为两条独立通路：

- **连接通路**：探活、SSE 订阅、消息收发与按钮交互。依赖 channel-service 暴露 HTTP 服务。
- **存储通路**：只读打开 channel-service 的历史库与归档库，读取会话历史。不依赖 HTTP。

纯入库实例只提供存储通路，仍然能被 agent 查看历史。

## 发现模型

### 连接目标

`discoverConsumerTargets` 只返回暴露了 HTTP 服务的实例：

- `platform.basic.enabled !== false`
- `consumer` 段存在且 `consumer.basic.enabled !== false`
- endpoint 来自 `CHANNEL_<实例ID>_SERVICE_ENDPOINT`，否则取 `consumer.basic.servicePort` 拼成本机地址

### 存储目标

`discoverHistoryTargets` 返回所有平台侧启用的实例，包含纯入库实例。每项提供：

| 字段 | 来源 |
|---|---|
| `id` | 实例 id |
| `type` | `platform.basic.type` |
| `exposed` | `consumer.basic.enabled !== false` |
| `historyFile` | `CHANNEL_<实例ID>_HISTORY_DB` 或 `CHANNEL_HISTORY_DB`，否则 `<dataRoot>/channels/history-<id>.db` |
| `archiveDir` | `CHANNEL_<实例ID>_ARCHIVE_DIR` 或 `CHANNEL_ARCHIVE_DIR`，否则 `<dataRoot>/archive/channel/<id>` |

service 仓库位置来自 `CHANNEL_SERVICE_REPO`，缺省为本仓库同级目录的 `channel-service`。

## 存储通路

### 历史 reader 管理器

`lib/channel-history/manager.js` 提供 `createChannelHistoryManager`：

- 按实例 id 缓存 `createChannelHistoryReader` 创建的只读连接。
- `contextMessages(instanceId, conversationKey, limit)` 读取会话历史，合并热库与归档库。
- `close(instanceId)` 与 `closeAll()` 释放连接。
- reader 的生命周期与连接监听器的 attach/detach 无关。

`channel-listen` 监听器通过注入的 reader 使用存储通路，不再自行创建和关闭 reader。

### channel.history RPC

读取顺序：

1. 用存储目标的 `historyFile` 与 `archiveDir` 通过 reader 管理器直读 SQLite。
2. 直读失败（文件不存在、跨主机、权限不足）时，若实例暴露了 HTTP，回退到 `GET /history`。
3. 两种情况都不可用时返回空列表并记录原因。

## 连接通路

连接管理器保持现有行为：探 `/health`，只对可达且运行中的实例 attach SSE 监听。纯入库实例没有 HTTP 端点，不进入连接清单。

`core.channelServices` 为每个存储目标保存一条记录：

| 字段 | 纯入库实例的值 |
|---|---|
| `endpoint` | `null` |
| `available` | `false` |
| `reason` | `storage-only` |
| `mode` | `storage` |
| `historyAvailable` | 是否成功打开历史库 |
| `connected` | `false` |

## 频道列表

`channel.list` 同时呈现连接目标与存储目标：

- 已暴露实例显示连接状态、收发能力和历史入口。
- 纯入库实例标记「仅存储」，endpoint 为 `null`，不提供连接、断开、收发消息按钮，保留历史查看入口。
- `channel.serviceInfo` 的实例数包含纯入库实例，连接数只统计可达的暴露实例。

## 实施步骤

1. 新增 `discoverHistoryTargets`，收敛历史文件与归档目录的路径计算。
2. 新增 `lib/channel-history/manager.js`，改造 `channel-listen` 使用注入的 reader。
3. `channel.history` 改为直读优先、HTTP 兜底。
4. `channel.list` 与 `channel.serviceInfo` 合并两类目标并输出存储状态。
5. 频道页面按实例状态控制按钮可见性。
6. 补充测试：双清单、纯入库历史查看、reader 生命周期、列表字段。

## 验证

- 发现：暴露实例同时进入两个清单；纯入库实例只进入存储清单。
- 历史：纯入库实例的 `channel.history` 能从 SQLite 读到消息；直读失败时回退 HTTP。
- 隔离：断开连接不影响历史读取；关闭 reader 不影响连接监听器。
- 列表：纯入库实例显示「仅存储」、无连接与收发按钮、保留历史入口。
