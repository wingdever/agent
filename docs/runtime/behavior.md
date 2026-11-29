# mode-selector (session mode layer: bare / persisted)

`core.chat()` 在进入 loop 之前按**显式信号** `ctx.mode === "bare"` 分流：命中 → NodeGraph 的 bare profile，否则 → NodeGraph 的 persisted profile。bare 是会话模式，不是 activity，也不是第二个 engine。

判定用显式 `mode` 而非 `!sessionId`：`persist = sessionId && store` 只控制落库，工具执行与 sessionId 无关；存在无 sessionId 但需完整工具循环的合法调用方，不能用「无会话」推断 bare。UI 的 `runBareChat` 显式传 `mode:"bare"`。

## bare (NodeGraph bare profile)

- no persistence: 不写 turn/step/message，历史只在 UI 的 `bareHistory`
- no tools: `tools=[]` 由 profile 硬约束，模型即使返回 tool_call 也不执行
- one request: `steps=1`，无 step 循环
- system prompt: 每轮重新装配，不读库、不缓存、不发 `system-prompt` 事件
- translation: 输入/输出翻译照常走 `builtin.translate-input` / `builtin.translate-output`
- events: `done` + `turn-end` 与 persisted 共用同一终态契约
- no plan-mode / todo / claim / nextStep 队列
- UI 仍用 flat 渲染 `onChatEventFlat`

## persisted (NodeGraph persisted profile)

- 选定 workspace/session，落库 sessions/turns/steps/messages
- 支持 tool_call 与多 step 循环
- 支持 hooks、pause/resume、subagent、channel 入口
- 同一 `[turn]` 日志与 `turn-end` 终态契约

## engine

`node-graph` 是唯一生产引擎。`linear` 已删除；`getLoop()` 对任何非生产名称告警并回落 `node-graph`，`AGENT_LOOP_ENGINE` 不再是生产开关。

# model-selector
when no model supply or select use model in user/providers.json

-- session-loop
while has_next_user_input():              -- turn
    history.append(user_message())
    step = 0
    while true:               -- step
        response = request(history)       -- 每次都要重新请求
        history.append(response.message)

        if response.tool_calls is empty:
            break                         -- 本 turn 结束

        for call in response.tool_calls:
            if approve(call):
                result = call()
            else:
                result = "refuse"
            history.append(tool_result(call.provider_call_id, result))
        step += 1

# turn termination
The step loop is unbounded (same as DSH's agent loop): it continues while the
model keeps returning tool_calls, and only the model ending its tool use (or an
abnormal end) closes the turn. There is no hard-coded step cap.

Every turn end leaves exactly one log line:

    [turn] session=… turn=… status=… reason=… steps=… tools=… duration=…ms

reason is one of:

| reason | status | meaning |
| --- | --- | --- |
| `no-tool-calls` | succeeded | normal end: the model returned content and no tool_calls |
| `truncated` | failed | `finish_reason=length`: the response was cut off |
| `empty-response` | failed | no content and no tool_calls |
| `model-request-error` | failed | the model request itself failed |
| `unexpected-exception` | failed | anything else thrown while running the turn |

Abnormal ends emit `turn-end {status, reason, steps, tools, durationMs, error}`
instead of `done`, so a failed turn is never rendered as an answer.
