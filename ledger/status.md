# 状态账目

## 当前形态

本地优先、可扩展的个人 AI Agent Harness，一套 core 驱动桌面 UI、HTTP/IPC、ACP、A2A 与 IM channels。生产 loop 引擎为 node-graph；UI 为 Electron + Web renderer；存储为 pg-micro 单文件库，schema 变更即重建数据库。channel 驱动与配置在 channel-service 仓库，本仓库只消费其 HTTP/SSE 面。

## 未决问题

- M7.6 的 Flutter 远程控制客户端尚未开工；Kotlin 本地客户端在 mobile-agent 仓库。
- 断点恢复与 subagent 完整能力仍在路线图中。
