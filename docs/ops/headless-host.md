# 无界面 host（常驻公网节点）

`host.js` 是不依赖 Electron 的无界面入口：同一套 `core`，只起本地回环 HTTP 与远程 mTLS 监听，供常驻服务器或手机远程控制使用。

## 定位

`host.js` 运行 agent 云端节点（server 节点），是个人 agent 三节点中的常驻侧：没有图形界面，常驻公网，供已配对的 `mobile-agent` 远程控制，也承载持续运行的任务与远程开发/学习的工作区。当前生态主线是「手机在外面远程连接 server 节点进行开发与学习」；节点间相互委托任务与分享能力属于后续阶段，不在本文件范围。

范围：core、回环 HTTP（本地管理、调试与自托管 Web UI）、远程访问（`core/remote` 与 `core/transports/remote.js`）、通道服务消费。`host.js` 与桌面入口共用 `core/channel-consumer/index.js` 的装配：按同级 `channel-service` 仓库的 `channels.json` 发现实例，探测 `/health` 后订阅消息流并跑对应 agent profile 的 turn；配置缺失或服务不可达时静默跳过。平台连接由独立的 `channel-service` 进程持有，`host.js` 不启动它。A2A、kb-service 不由 `host.js` 启动；需要一个 core 进程独占同一份 `data/` 与 `user/`。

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
| `AGENT_AUTH_TOKEN` | 空 | 自托管 Web 登录令牌；配置后 `/` 需要先经 `/login` 换取签名 cookie |
| `AGENT_PUBLIC_ORIGIN` | 空 | 公网 HTTPS origin（如 `https://agent.example.com`），用于同源校验与 `Secure` cookie |
| `AGENT_REMOTE_PORT` | 设置文件的 `remote.port` 或 `18766` | 设置即启用远程监听 |
| `AGENT_REMOTE_HOST` | 设置文件的 `remote.host` 或 `0.0.0.0` | 远程监听地址 |
| `AGENT_REMOTE_URL` | 自动推导 | 写进配对载荷与 `remote.status` 的公网地址，如 `https://203.0.113.10:18766` |

## 自托管 Web 入口

`host.js` 同时把仓库的 `ui/web` 目录作为静态页面提供，桌面浏览器与手机浏览器/PWA 用同一套页面，不需要单独安装客户端。

- 静态服务只解析 `ui/web` 内的文件（拒绝 `..` 与符号链接逃逸）；HTML 不缓存，其余资源可缓存。
- 配置 `AGENT_AUTH_TOKEN` 后，未携带有效 cookie 访问 `/` 会跳转到 `/login`：输入令牌经 `POST /api/login` 换取 HMAC 签名的 `HttpOnly`、`SameSite=Strict` cookie（`AGENT_PUBLIC_ORIGIN` 为 `https://` 时带 `Secure`），有效期 7 天；`POST /api/logout` 清除。登录失败按 IP 每 60 秒最多 5 次。
- `/api/call` 接受同源 cookie，或 `Authorization: Bearer`（`AGENT_API_TOKEN`）；带 cookie 的浏览器调用要求 `Origin` 与 `AGENT_PUBLIC_ORIGIN` 或当前 `Host` 一致。`/api/auth` 返回是否已登录，`/healthz` 公开返回 `{ ok: true }`。
- 页面里的 `ui/web/api.js` 在 http/https 页面下以 `location.origin` 为 API 基址并自动带 cookie；401 时跳转 `/login`。Electron 下仍走 preload 提供的 IPC / 启动令牌。
- `18765` 仍只绑回环：公网访问由宿主反向代理终止 TLS 后转发到 `127.0.0.1:18765`，只放行 443，不要把 18765 直接暴露到公网。反代需保留 `Host`、`X-Forwarded-*` 并支持 SSE 长连接（关闭代理缓冲）。

nginx 最小示例（TLS 证书与域名自行准备，`AGENT_PUBLIC_ORIGIN` 与之保持一致）：

```nginx
server {
  listen 443 ssl http2;
  server_name agent.example.com;
  ssl_certificate /path/fullchain.pem;
  ssl_certificate_key /path/privkey.pem;
  location / {
    proxy_pass http://127.0.0.1:18765;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_buffering off;
    proxy_read_timeout 1h;
  }
}
```

不需要公网入口时，用 `ssh -L 18765:127.0.0.1:18765` 在本地浏览器访问 `http://127.0.0.1:18765` 也能打开同一套页面（此时不要设置 `AGENT_PUBLIC_ORIGIN=https://...`，否则 `Secure` cookie 不会在 http 下发送）。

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
Environment=AGENT_AUTH_TOKEN=<随机长令牌>
Environment=AGENT_PUBLIC_ORIGIN=https://agent.example.com
ExecStart=/usr/bin/env pnpm host
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
```

把 `pnpm` 换成服务器上的实际路径（或 `node host.js`），并按运行用户调整 `WorkingDirectory` 与 `user/` 权限（`chmod 600 user/providers.json user/remote/host_key user/remote/authorized_keys`）。

## 安全边界

- 公网只需放行远程端口（或 L4 透传的 443）与 Web 反代端口（443）；`18765` 只绑回环，不对外。
- 自托管 Web 令牌只通过 `/login` 表单提交，不放进 URL 或 localStorage；未配置 `AGENT_AUTH_TOKEN` 时静态页可直接打开但 `/api/call` 的浏览器调用仍会被拒绝。
- 远程监听是双向 TLS：客户端证书公钥在 `user/remote/authorized_keys` 才被识别为已配对设备；未配对客户端只能调用 `remote.pair`，其余一律 `401 unpaired`。
- 已配对设备与电脑本机 UI 同权（含工具执行与权限审批）；只配对自己的设备，撤销用 `remote.revoke` 或删 `authorized_keys` 行。
- `user/` 不进 git，模型 key、主机私钥与授权设备表只留在运行机器上。

## 内存

4G 内存服务器只跑 Node core 时余量充足；不要在该进程上装/跑 Electron，不要把本地大模型或重型 MCP 一起塞进同一台机器，先按实际 RSS 实测再决定是否叠加 `network-relay`、`kb-tree` 等。
