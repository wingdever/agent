# 从 agent 拆出：什么搬走了，什么留下了

拆出时间 2026-12-09，源仓库 `github.com/wingdever/agent`（HEAD `bd613e9`）。
本文记录代码映射关系和两处运行语义的变更。

## 搬到这里的内容

| 原路径（agent） | 新路径（本仓库） |
|---|---|
| `channels/contract.js` | `packages/contract/contract.js` |
| `channels/session-namespace.js` | `packages/contract/session-namespace.js` |
| `accounts/errors.js` | `packages/platform-kit/errors.js` |
| `accounts/auth/index.js`、`oauth-refresh.js` | `packages/platform-kit/auth/` |
| `accounts/outbound/queue.js`、`segment.js` | `packages/platform-kit/outbound/` |
| `accounts/registry-kit.js` | `packages/platform-kit/registry-kit.js`（去掉了目录扫描） |
| `lib/net/direct-fetch.js` | `packages/platform-kit/net/direct-fetch.js` |
| `channels/manager.js`、`callback.js` | `packages/host/` |
| `channels/inbound/{admission,dedupe,pipeline}.js` | `packages/host/inbound/` |
| `lib/channel-service/runtime.js` | `packages/host/runtime.js`（改名为 host 生命周期） |
| `lib/channel-history/*` | `packages/host/history/` |
| `lib/channel-lock.js`、`channel-token.js` | `packages/host/lock.js`、`token.js` |
| `lib/paths/index.js` | `packages/host/paths.js`（语义变了，见下） |
| `channels/qq/*` | `packages/driver-qq/` |
| `channels/feishu/*` | `packages/driver-feishu/` |
| `channels/yunhu/*` | `packages/driver-yunhu/` |
| `services/channel-run/cli.js` | `services/run/cli.js`（重写） |
| `test/channels/**` 大部分 | `test/host/`、`test/{qq,feishu,yunhu}/`、`test/fake/` |

## 留在 agent 的内容

| 路径 | 为什么留下 |
|---|---|
| `lib/channel-send/` | core 侧 HTTP 客户端（`POST /proactive`），纯消费者 |
| `lib/channel-listen/` | core 侧 SSE 消费者 |
| `lib/channel-interactions/` | core 侧交互流消费者 |
| `lib/channel-service/mode.js` | core 侧读 endpoint / token 的配置解析 |
| `channels/inbound/sessions.js` | 把消息变成 core 会话，import 了 `lib/agent-profile`；是 core 的适配器，不是通道实现 |
| `accounts/errors.js`、`outbound/queue.js` | `proxies/lark/` 也在用，不能整体搬 |
| `lib/channel-lock.js`、`lib/channel-token.js` | worker bridge 与 core/config 复用的通用信任工具，不是通道实现 |
| `lib/channel-history/reader.js` | core 侧回放读 history db 用 |
| `lib/channel-history/sqlite-adapter.js` | a2a-service、worker-service 与回放 reader 共用的 SQLite WAL 适配器；工具本身与 channel 业务无关 |

## 三处语义变更

**1. `paths.js` 不再推断仓库根。**
原来是 `PROJECT_ROOT = resolve(__dirname, "../..")`，数据落 `PROJECT_ROOT/data/...`。搬出后这个推断会指到包源码目录。现在改为显式输入：

```js
setDataRoot(dir)                     // CLI --data-dir
dataRoot()                           // $CHANNEL_SERVICE_DATA_DIR → ~/.channel-service
channelDataPath(file)                // <root>/channels/<file>
```

**2. `registry.js` 不再扫目录。**
`createChannels({ drivers, config, deps })` 接收显式驱动表，`services/run/drivers.js` 是唯一列出平台的地方。这样启动 QQ 不会再加载飞书 SDK。副作用：配置里出现未注册的 `type` 会直接报错，而不是「恰好有目录就加载」。

**3. 驱动可以贡献进程级依赖。**
新增可选导出 `depsFor({ instance, deps })`。飞书用它懒加载 `@larksuiteoapi/node-sdk`——原来 `cli.js` 顶层 import 了 `sdk-connect.js`，导致任何通道启动都会解析 Lark SDK，这处耦合已消除。
