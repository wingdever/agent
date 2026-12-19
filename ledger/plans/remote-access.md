# 远程访问实现规划

agent 端实现 agent-specs `docs/v2/remote/auth.md`：手机经网络、以公私钥认证控制本机 agent。客户端实现见 mobile-agent 的账目。

## 当前阶段

服务端已落地并经本机端到端验证（临时库与临时密钥目录，Node 扮两台手机）：无证书与未配对被拒（`unpaired`）、错码与复用码被拒、配码成功且客户端看到的主机指纹与二维码一致、电脑上确认路径、已配对设备调用 `session.list`、远程设备开窗被拒（`permission_denied`）、撤销后被拒。自签证书经 `openssl verify` 校验。

## 任务

- 已完成：`core/remote/`（密钥、证书、`authorized_keys`、配对）、`core/transports/remote.js`、`core/rpc/handlers/remote.js`、控制面策略、launcher 启动开关、错误码 `unpaired`。
- 已与 mobile-agent 客户端真机联调（经 USB 端口转发）：配对、会话列表、新会话、流式回复、停止、撤销。
- 已做 UI（设备页「手机远程访问」：开关、二维码、设备列表与移除、任何视图下的"允许设备连接？"弹窗），新增 `remote.status`、`remote.setEnabled`；已在无头浏览器里对临时 agent 走通扫码码配对、允许、拒绝、移除、关闭。
- 待办：经局域网与真手机扫码联调。

## 验收

- 手机扫码配对一次后，重启两端仍可直接连接，无需输入任何内容。
- 撤销设备后该设备立即被拒，其他设备不受影响。
