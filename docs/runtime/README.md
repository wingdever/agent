# runtime

## 范围
一轮会话从输入到终止的执行路径，以及轮次内暂停 / 继续控制。

- [`control-plane.md`](control-plane.md)：管理面命令契约、actor/scope、确认、审计与工具面。
- [`remote-access.md`](remote-access.md)：远程访问：双向 TLS 监听、主机密钥与 `authorized_keys`、配对命令。
- [`acp.md`](acp.md)：ACP 协议适配层的方法、事件与权限映射。
- [`acp-bridge.md`](acp-bridge.md)：ACP Bridge 的 host API、service actor、认证与失败语义。
- [`a2a.md`](a2a.md)：A2A 协议映射、Task/Context 语义与兼容路径。
- [`a2a-service.md`](a2a-service.md)：已实现的 A2A service + Agent Profile 拆分；Profile 驱动 tools/autonomy/workspace，core 通过 `a2a-listen` 消费 Task。
