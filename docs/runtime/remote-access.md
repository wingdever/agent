# 远程访问（Remote Access）当前形状

手机等客户端经网络控制本机 agent。契约见 agent-specs `docs/v2/remote/auth.md`；本文只记 agent 侧的落点。

## 1. 开关与监听

- 默认关闭。在 设备 页的「手机远程访问」开关（`remote.setEnabled`）当场起停并写入 `user/settings.json` 的 `remote.enabled`；也可直接改该字段，`remote.port`（默认 `18766`）、`remote.host`（默认 `0.0.0.0`）可改；环境变量 `AGENT_REMOTE_PORT` 也会开启并覆盖端口。
- 监听归 `core.remote` 管：launcher 交给它一个建监听的函数（`setListener`），启动时按设置开启；之后 `startListener` / `stopListener` 由开关调用。失败只记日志，不影响本地应用。`remote.status` 返回开关、地址、主机指纹、配对窗口（开着时含配对码）、待批请求与已配对设备，供 UI 一次读取。
- 无界面常驻可用 `host.js`（`pnpm host`，见 `docs/ops/headless-host.md`）：设置 `AGENT_REMOTE_PORT` 即启用远程监听，`AGENT_REMOTE_URL` 覆盖配对载荷里的公网地址；配对请求由终端提示或本地回环 `remote.pairing.answer` 审批。
- 监听只收 HTTPS（`core/transports/remote.js`），路径与本地相同：`POST /api/call`，普通命令回 JSON，流式命令回 SSE（共用 `core/transports/http.js` 的 `serveApiCall`）。

## 2. 密钥与文件

全部在 `user/remote/`，权限 0600：

| 文件 | 内容 |
|---|---|
| `host_key` | 主机私钥（ECDSA P-256，PKCS#8 PEM），首次用到时生成 |
| `authorized_keys` | 已授权客户端，每行 `<base64 SPKI DER> <name> added=<ts> [seen=<ts>]`；删行即撤销 |

主机证书每次启动由 `core/remote/keys.js` 用主机私钥自签（手写 DER，无 X.509 依赖）；指纹只取决于公钥，因此重签不改变客户端固定的指纹。`seen` 每个客户端至多每分钟写一次。

## 3. 认证

TLS 握手要求客户端证书（`requestCert`，不做 CA 校验）。取对端证书公钥算指纹：

- 在 `authorized_keys` 中：actor 为 `{ kind:"ui", id:"remote:<指纹>", scopes:["*"] }`，与本机 UI 同权（契约："以本机所有者身份调用"）。控制面已有的 `remote` actor 种类留给将来更窄的远程管理面，本功能不用。
- 不在其中（或没有证书）：只能调 `remote.pair`，其余一律 `401 {code:"unpaired"}`。

## 4. 配对

`core/remote/index.js` 的 `RemoteAccess`（挂在 `core.remote`）：

- `remote.pairing.start` 开 120 秒窗口，返回二维码内容 `{v, url, host, code, expires_at}`；`url` 取第一块非回环 IPv4 网卡地址。配对码一次有效。
- `remote.pair {name, code}`：码对且窗口未过期即写入 `authorized_keys`。
- `remote.pair {name}`（无码）：请求挂起等待本机用户在 120 秒内 `remote.pairing.answer {payload:{fingerprint, allow}}`；`remote.pairing.pending` 列出等待中的请求。
- `remote.devices` 列出已配对设备；`remote.revoke {payload:{fingerprint}}` 撤销。
- 开窗、列待批、批准只给本机用户（actor id 以 `remote:` 开头的一律 `permission_denied`）；已配对设备可列设备、可撤销（含自己）。

## 5. 已知缺口

- UI 靠每 3 秒轮询 `remote.status` 发现配对请求（没有推送通道）；应用不在前台时请求照样会弹出，但看不到就会在 120 秒后超时。
- 主机密钥无轮换命令；删除 `host_key` 后重启即换钥，所有客户端需重新配对。
