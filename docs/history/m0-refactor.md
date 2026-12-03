# M0 重构记录

> 历史评审，不是当前契约。本文记录 M0 时期 core 的模块构成与转发链路。

## core 模块构成与调用关系（M0 当时）

`core` 是 Agent 的后端核心（CommonJS，Node 运行）。M0 重构把原本集中在 `index.js` 的 `AgentCore` 拆为多个独立模块：类只保留「转发壳」，对外接口（`createCore` 返回的 `core` 对象、`chat`、事件）完全不变。

### 1. 文件构成

```mermaid
graph TD
    subgraph AgentCore["AgentCore（对外接口不变）"]
        IDX["index.js<br/>AgentCore 类 + 转发壳<br/>createCore / chat / handleCall"]
    end

    subgraph M0拆分["M0 拆出的模块（model-call 模块）"]
        STREAM["model-request.js + response-process.js + stream-render.js<br/>issueRequest / stream / emitUsage / renderDelta"]
        USERIN["user-input/<br/>prepareUserInput<br/>(user-references)"]
        TANCHOR["token-anchor.js<br/>recordTokenAnchor"]
        CRUN["compaction-runner.js<br/>surfaceNodes / requestMessages / summarizeMessages<br/>pruneToolResults / runCompaction / compactSession<br/>maybeCompactStep / resolveContextWindow"]
    end

    subgraph 既有依赖["既有核心模块（M0 未改）"]
        COMP["compaction.js<br/>压缩检查/落库"]
        TMETER["token-meter.js<br/>anchorFrom"]
        BCHAT["loops/node-graph.js<br/>bare profile"]
        TRANS["translation.js"]
        SYSP["system-prompt.js"]
        PERM["permissions.js / fs-policy.js"]
        LOOPS["loops/loops-config.js"]
    end

    IDX -->|require + 转发| STREAM
    IDX -->|require + 转发| TANCHOR
    IDX -->|require + 转发| CRUN

    CRUN -->|调用| STREAM
    CRUN -->|调用| COMP
    STREAM -->|用量累计| TMETER
    TANCHOR -->|锚点计算| TMETER
    IDX --> BCHAT
    IDX --> TRANS
    IDX --> SYSP
    IDX --> PERM
    IDX --> LOOPS
```

### 2. 调用关系（M0 转发链路）

`index.js` 把原 `_stream` / `_emitUsage` / `_recordTokenAnchor` / 压缩系列方法改造为转发壳，调用方（cli / web api / tests）拿到的 `core` 对象行为与拆分前一致。引用解析已从 `core` 上摘除，独立为 `core/user-input`（由 `prepareUserInput` 收口两条 loop 路径的输入准备），不再挂在 `core` 上。

```mermaid
sequenceDiagram
    participant Caller as 调用方(chat API)
    participant Core as index.js AgentCore
    participant CR as compaction-runner
    participant SM as stream
    participant RF as user-input (prepareUserInput)
    participant TA as token-anchor
    participant CM as compaction(既有)

    Caller->>Core: chat(messages, sessionId, ...)
    Core->>Core: _runLoop(...)
    Core->>RF: prepareUserInput(core, ctx)
    RF-->>Core: pendingRefs[]
    Core->>SM: stream(core, opts)
    SM-->>Core: SSE 事件流(token/usage/...)
    Core->>TA: recordTokenAnchor(core, opts)
    TA-->>Core: token 锚点
    Note over Core,CM: 自动压缩压力触发
    Core->>CR: maybeCompactStep(core, opts)
    CR->>CR: surfaceNodes / requestMessages / summarizeMessages
    CR->>CM: 压缩检查与落库
    CR->>SM: stream(core, opts) 摘要生成
    CR-->>Core: 压缩完成
    Core-->>Caller: 事件流结束 / 响应
```

### 3. 拆分要点

- **纯转发，接口不变**：`createCore` 返回的 `core` 对象结构、`chat`、`handleCall`、`requestApproval`、`requestUserQuestion` 未动；`compaction-runner` 通过 `core._selectTools()` / `core._toolDefs()` / `core._resolveTarget()` 回调类内方法，避免循环依赖。
- **流式与用量**：`model-call` 模块拆为三子模块——`model-request.js`（payload 构造 + effort 翻译 + `postChatCompletions`）、`response-process.js`（`stream` / `emitUsage`，读响应 + 累积 + 归一化）、`stream-render.js`（增量 → UI 事件的渲染层）。`stream` 依赖 `core.reasoningParamFor` / `core.effort` / `core.model` / `core.baseUrl` / `core.apiKey`。
- **压缩自治**：`compaction-runner` 自带 `resolveContextWindow`（不 import `index.js`），仅向上发 `compaction` 事件，由 UI 层（`compaction-ui.js`）呈现。
- **token 锚点**：`token-anchor.js` 仅依赖 `token-meter.anchorFrom`，与对话循环解耦。

## stream-refactor 背景

模型请求与流式输出的模块化重构：让「流式 = 非流式 + 对中间流式输出的动态渲染」在代码结构上也显式成立。

`response-process.stream` 把「发请求 + 整段解析 / 逐片解析 + 事件发射 + 归一化返回」揉在一个函数两个分支。流式分支（SSE 解析）与非流式分支（整段读 JSON）各自重复了归一化（构造 `{role, content, reasoning_content, tool_calls, finish_reason, usage}`）与 `token` / `reasoning` 事件发射；实时渲染与累积交织而非分层。
