# device-link 实现规划

agent 端实现设备互联。本规划只管 agent 侧代码落地与验证；移动端实现见 mobile-agent 的账目，规格演进见 agent-specs 的账目。

## 当前阶段

全部命令已实现并与手机端到端联通：握手、provider 配置、公共存储文件浏览、文本读写、二进制分片上传/下载、UI 树读取与语义操作，均经真机验证。

## 前置依赖

- adb（Android Debug Bridge）可用；连接时经 `adb forward` 把 PC 端口转到手机 TCP 端口。
- 桌面 AT-SPI 采集：独立 spike 验证，不阻塞主线。

## 链路

经 adb forward 的 TCP 通道：手机 app 在 loopback 监听，桌面 `adb forward tcp:<local> tcp:<phone>` 后连入，跑 device-link 帧协议。`core/device-link/adb.js` 的 `createAdbLinkFactory` 负责建立转发并产出字节 link，上层 session/router 不感知传输差异。采用 adb 通道是因目标设备（LineageOS）不执行 AOA accessory 切换。

## 任务

- 骨架：`core/device-link/` 子域含命令路由、长度前缀分帧、`callId` 并发、手动 `hello` 握手、`device.info`、连接管理器。
- provider 配置：`device.config.providers.get/upsert/sync`，对接 agent provider registry。
- 文件：`device.fs.*`（list/read/write/remove + readChunk/writeChunk 二进制分片）带 `root` 参数切换 app/dedicated/managed/db 四根（与 mobile-agent 文件组织对齐）；`device.storage.status`/`activate` 查询与切换目录集合；桌面侧文件面板四个位置切换，支持下载/上传，`db` 只读（见 `agent-specs/docs/v1/device-link/files.md`）。
- UI：`device.ui.tree`/`act` 透传到手机读其 H5 DOM 并操作。桌面侧自身 UI 树采集（AT-SPI）暂缓——当前环境无 AT-SPI 栈，且场景不需要读桌面界面。
- UI 与桥接：活动栏设备页经 `device.call`/`device.status`/`device.connect`/`device.disconnect` 读取与控制。
- 模型工具：`tools/device/` 包的 `phone_ui_view`（读）与 `phone_ui_act`（写）。经 `device.ui` 授权（`core/policy/capabilities.js`）只开放 `device.ui.tree`/`act` 两条命令，不开放通用 `device.call`；首次调用自动连接。渲染只给可操作节点完整 id，其余按名字缩进，重复项保留键。工具对会话可见须由智能体 profile 选中（主 profile 为 `selected` 模式时需把两者加入其 `tools`）。`core.dispose()` 断开 device-link，避免残留 socket 让进程不退出。已用真实模型验证：view → act（`nav[agents]`）→ 正确列出手机智能体。
- 手机能力工具：`phone_notify`、`phone_clipboard`（写）与 `phone_location`、`phone_calendar`（读），同在 `tools/device/`。经 `device.phone` 授权只开放四条 `device.phone.*` 命令（agent-specs v1 `device-link/commands.md`「手机能力」）；每项在手机上另有开关，默认关闭、只能由手机用户打开，关闭时手机回失败响应，工具原样转述。日历按本机时区显示。已在真机验证：开关关闭时被拒，打开通知与剪贴板后发通知、写剪贴板成功。

## 约束

- 命令面独立于 `core.rpc`，不进 `core/transports/` 注册表；UI 经 `device.call` 桥接进入。
- `core/device-link/` 以 `index.js` 为唯一对外入口，不反向 import core 内部文件。
- 文件边界：桌面侧为 agent 项目根，路径相对解析、拒绝越界。

## 验收

- 构建与静态检查通过，`pnpm graph` 无新增 error 级违规。
- 契约单测覆盖命令参数与结果、三类信封帧、事件类型、UI 树字段的关键形状。
- 真机交互由用户验收：已确认经 adb 通道握手并读到手机 device.info 与 provider 配置。
