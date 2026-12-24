# 状态账目

## 当前形态

本地优先、可扩展的个人 AI Agent Harness，一套 core 驱动桌面 UI、HTTP/IPC、ACP、A2A 与 IM channels。生产 loop 引擎为 node-graph；UI 为 Electron + Web renderer；存储为 pg-micro 单文件库，schema 变更即重建数据库。channel 驱动与配置在 channel-service 仓库，本仓库只消费其 HTTP/SSE 面。`session.fork` 经 RPC 暴露从历史边界派生子会话，复用 `session_forks` 与 fork 感知 surface 回放。

## 未决问题

- M7.6 的移动控制面由 mobile-agent 实现，配对与会话交给电脑运行已通，远程审批、断线重连与多服务器待做；不建 Flutter 客户端。
- 断点恢复与 subagent 完整能力仍在路线图中。
