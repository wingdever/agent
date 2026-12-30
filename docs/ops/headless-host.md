# 无界面 host（常驻公网节点）

`host.js` 是不依赖 Electron 的无界面入口：同一套 `core`，只起本地回环 HTTP 与远程 mTLS 监听，供常驻服务器或手机远程控制使用。

## 定位

`host.js` 运行 agent 云端节点（server 节点），是个人 agent 三节点中的常驻侧：没有图形界面，常驻公网，供已配对的 `mobile-agent` 远程控制，也承载持续运行的任务与远程开发/学习的工作区。当前生态主线是「手机在外面远程连接 server 节点进行开发与学习」；节点间相互委托任务与分享能力属于后续阶段，不在本文件范围。

范围：core、回环 HTTP（本地管理/调试）、远程访问（`core/remote` 与 `core/transports/remote.js`）。channels、A2A、kb-service 与静态 Web 页面暂不由 `host.js` 启动；需要一个 core 进程独占同一份 `data/` 与 `user/`。

## 启动

```bash
cd ~/Projects/agent
pnpm install
AGENT_REMOTE_PORT=18766 pnpm host
```

首次启动若缺少 `user/providers.json`、`user/kb-service.json`，会从 `assets/user/` 复制模板；填入模型 API key 后重启生效。

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENT_PORT` | `18765` | 本地回环 HTTP 端口，固定绑定 `127.0.0.1` |
| `AGENT_API_TOKEN` | 空 | 配置后本地 `/api/call` 需要 Bearer token；不配置时仅回环非浏览器调用可信 |
| `AGENT_REMOTE_PORT` | 设置文件的 `remote.port` 或 `18766` | 设置即启用远程监听 |
| `AGENT_REMOTE_HOST` | 设置文件的 `remote.host` 或 `0.0.0.0` | 远程监听地址 |
| `AGENT_REMOTE_URL` | 自动推导 | 写进配对载荷与 `remote.status` 的公网地址，如 `https://203.0.113.10:18766` |

## 手机配对与审批

1. 手机在 `mobile-agent` 的「设置 › 远程访问 › 手动输入地址」填 `服务器IP:18766`，核对显示的指纹与 `host.js` 启动日志里的 `host key` 一致。
2. 手机发起 `remote.pair` 后，服务器终端会打印待批请求并询问：

   ```text
   [pairing] Allow "Xiaomi ..." (SHA256:...)? [y/N]
   ```

   输入 `y` 后写入 `user/remote/authorized_keys`，手机完成配对。
3. 服务以 systemd 等无 TTY 方式运行时，通过本地回环 RPC 审批：

   ```bash
   curl -s -X POST http://127.0.0.1:18765/api/call \
     -H 'Content-Type: application/json' \
     -d '{"fn":"remote.pairing.pending"}'
   curl -s -X POST http://127.0.0.1:18765/api/call \
     -H 'Content-Type: application/json' \
     -d '{"fn":"remote.pairing.answer","params":{"payload":{"fingerprint":"SHA256:...","allow":true}}}'
   ```

   若配置了 `AGENT_API_TOKEN`，加 `Authorization: Bearer <token>`。
4. 也可以生成一次性配对码（二维码载荷，含 `url`、`host`、`code`）：

   ```bash
   curl -s -X POST http://127.0.0.1:18765/api/call \
     -H 'Content-Type: application/json' \
     -d '{"fn":"remote.pairing.start"}'
   ```

`AGENT_REMOTE_URL` 用于服务器位于 NAT 后或使用域名时修正载荷里的地址；不要用会终止 TLS 的 L7 反向代理，客户端固定的是主机证书指纹与双向 TLS。

## systemd 示例

```ini
[Unit]
Description=agent headless host
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/home/wing/Projects/agent
Environment=AGENT_REMOTE_PORT=18766
ExecStart=/usr/bin/env pnpm host
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

把 `pnpm` 换成服务器上的实际路径（或 `node host.js`），并按运行用户调整 `WorkingDirectory` 与 `user/` 权限（`chmod 600 user/providers.json user/remote/host_key user/remote/authorized_keys`）。

## 安全边界

- 公网只需放行远程端口（或 L4 透传的 443）；`18765` 只绑回环，不对外。
- 远程监听是双向 TLS：客户端证书公钥在 `user/remote/authorized_keys` 才被识别为已配对设备；未配对客户端只能调用 `remote.pair`，其余一律 `401 unpaired`。
- 已配对设备与电脑本机 UI 同权（含工具执行与权限审批）；只配对自己的设备，撤销用 `remote.revoke` 或删 `authorized_keys` 行。
- `user/` 不进 git，模型 key、主机私钥与授权设备表只留在运行机器上。

## 内存

4G 内存服务器只跑 Node core 时余量充足；不要在该进程上装/跑 Electron，不要把本地大模型或重型 MCP 一起塞进同一台机器，先按实际 RSS 实测再决定是否叠加 `network-relay`、`kb-tree` 等。
