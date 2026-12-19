# 跨仓库协作

## 决策

agent 与外部项目靠接口传数据协作，不保留两套真值，不维护臃肿的共享接口或共享代码包，不引入运行时版本握手。channel 驱动与配置拆到 channel-service，agent 只消费其 HTTP/SSE 面。

## 背景与约束

agent 与 channel-service、mobile-agent、agent-specs 分仓开发。需要共享的是契约与数据形状，不是实现。

## 取舍

- 不采用 `/health` 加 `historySchemaVersion` 做版本握手；靠 PR 评审与契约测试保证对齐。
- 不把 errors / queue / lock / token 全收进共享包；各仓自持，经接口传数据。
- 不把 e2e 移到新仓库；在 agent 内重写为 fake HTTP。

## 后果与边界

新增跨仓能力时先定义接口与数据形状。跨生态约定由 agent-specs 维护；单一实现的需求留在各仓库。agent 对外暴露的 RPC 命令、事件与工具名单记在 agent-specs `fixtures/v1/impl/agent.json`，增删或改名时同步改它；mobile-agent 有同类能力时沿用 agent 的名字与形状。
