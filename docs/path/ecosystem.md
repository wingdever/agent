# 生态

## 定位

agent 是生态的核心与集成中心：AgentRuntime、node-graph loop、工具系统与权限门控都在这里，外部能力经 MCP 汇聚后由 profile 决定装配。外部项目保持独立仓库、许可证与生命周期，agent 只持有对接点，不把它们纳入 git 结构，也不建元仓库。

生态构建是 roadmap 的长期目标之一。roadmap 的 M7 `agent-colony` 指 agent 自身的常驻使命生态（agent、subagent、agent-team），与外部项目生态分属两个层次：外部生态提供知识、检索、技能与信息获取的能力底座，colony 是 agent 内部的组织形态。

## 成员

### agent

核心运行时。对外通过 `user/mcp.json` 注册外部 MCP server，工具动态发现；对内用 builtin hook 在 `assemble-input` 阶段注入内置链的外部资料检索结果。

### channel-service

IM 通道服务，独立进程持有平台连接、消息历史与 HTTP/SSE 端点。agent 侧只做消费者：订阅入站消息、跑 turn、通过 `POST /proactive` 回送；不含任何驱动代码。配置与契约见 `docs/accounts/channels/channel-service.md`。

### rag

检索引擎，对任意路径下的文档集建向量索引。MCP 暴露 `search_docs`、`ask_docs`、`reindex_docs`、`rag_stats`、`list_collections`。当前文档集：`default`（`~/Documents`）与 `kbtree`（`kb-tree/trees`）。

### kb-tree

结构化知识库，既包含持有的知识，也包含自行建构的方法。`trees/` 下按知识树组织；`tools/kb-mcp` 提供读写 MCP，`tools/kb-index` 提供本地索引与评测。

### skills-hub（规划中）

技能库，集中存储、管理与分发 agent 技能。当前尚未建立，技能暂由 `~/.agents/skills` 公地与各项目 `skills/` 目录承担。

### netseeker（规划接入）

信息抓取层，承担生态的爬虫角色：多源抓取正文并做跨源交叉验证，配套结构化知识库。

## 协作方式

### 接入

外部项目以 MCP 接入 agent 的 `user/mcp.json`（`servers` 键）。agent 侧不写适配代码，工具由 MCP 动态发现。

channel-service 是例外：它走 HTTP/SSE 而不是 MCP。agent 按约定位置发现服务仓库，从中读取实例清单（id/type/servicePort）并构造 endpoint；订阅 `/messages/subscribe` 取入站消息、回送 `/proactive`。平台凭据与历史库全在服务仓库，agent 不持有；agent 侧只保留 `user/channel-bindings.json`（实例 → agent profile 绑定）。两仓靠接口字段协作，不共享代码包。

### 数据分工

rag 是引擎、作用于文档集；kb-tree 是知识库，其 `trees/` 作为 rag 的一个文档集，`skills/` 与 `tools/` 是建构方法、不进索引。agent 内置 `scripts/rag.js` 的检索走 builtin hook 注入外部资料，与 rag MCP 的本地文档检索是两套入口。

索引由 agent 显式调用 reindex 更新。kb-tree 的 `index/` 是生成物、被 `.gitignore` 忽略，需本地重建。

### 写入

`kb-mcp` 的 `write_node` / `write_node_file` 做原子写与路径安全校验，不校验知识规范。内容按 `skills/kb-tree` 构造，写后跑 lint 并重建索引；写后返回 `index.ok=false` 是索引过期的预期信号。
