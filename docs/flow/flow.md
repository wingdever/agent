# flow 节点图编排

## 范围

flow 是用户手工编辑、可保存复用的节点图。用户画图、配参数，本项目后端按图执行，每个节点的输入输出都落库。本文记录图的数据模型、节点契约、执行语义、存储与接口；界面是这套数据的一个渲染。

## 1 定位

- **图是数据**：一份 `{ nodes, edges, workdir? }` 的 JSON 文档。执行器读它决定执行顺序，不把图编译成代码。
- **与 agent 层无关**：一次执行不创建 Agent 实例、不归属会话、不进轮次。节点拿到的能力只有两项：一次模型调用、一次工具执行。
- **与 `workflow` 工具无关**：workflow 是模型现场写的脚本；flow 是用户提前画的图。两者不互相调用，也不共享状态。
- **可保存、可重放**：图定义与每次执行（节点级输入输出）都落库，历史可查。

## 2 数据模型

### 2.1 图定义

```json
{
  "nodes": [
    { "id": "start_1", "type": "start", "position": {"x": 60, "y": 120}, "data": {} },
    { "id": "llm_1", "type": "llm", "position": {"x": 260, "y": 120}, "data": { "prompt": "总结：{{text}}" } },
    { "id": "end_1", "type": "end", "position": {"x": 520, "y": 120}, "data": {} }
  ],
  "edges": [
    { "id": "e1", "source": "start_1", "sourcePort": "out", "target": "llm_1", "targetPort": "in" },
    { "id": "e2", "source": "llm_1", "sourcePort": "out", "target": "end_1", "targetPort": "in" }
  ],
  "workdir": "."
}
```

- `nodes[].id` 是稳定的字符串 id，边的两端按它引用。
- `nodes[].position` 只给画布用，执行器忽略。
- `nodes[].stage` 可选，取值 `retrieve`（知识检索与写回）或 `answer`（用户回答），只给画布分组用，执行器忽略。
- `edges[].sourcePort` / `targetPort` 是端口名，必须在该节点类型的输出 / 输入列表里。
- `edges[].background` 可选布尔值，标记这条边进入后台分支；后台分支的执行与记录见 3.7。
- `workdir` 可选，是工具节点执行时的相对工作目录，缺省为项目根。

### 2.2 节点类型

每种类型声明输入端口、输出端口和可配置字段。**同一份声明同时驱动画布与执行器**：画布据此画端口与表单，执行器据此校验边、决定分支。

| 类型 | 输入 | 输出 | 字段 |
|---|---|---|---|
| `start` | 无 | `out` | 无。它的输入就是本次运行的输入。 |
| `llm` | `in` | `out` | `system?`、`prompt`、`schema?`、`model?`、`maxTokens?` |
| `tool` | `in` | `out` | `tools[]`、`name`、`args` |
| `condition` | `in` | `true` / `false` | `field`、`op`、`value` |
| `kb-retrieve` | `in` | `out` | `system?`、`prompt?`、`maxRounds?`、`maxToolCalls?`、`maxTokens?` |
| `kb-query` | `in` | `out` | `keywords?`、`top?` |
| `kb-writeback` | `in` | `out` | `mode?`、`path?`、`buildIndex?` |
| `end` | `in` | 无 | 无。到达它的值就是本次运行的输出。 |

`tool` 的 `tools` 为空或省略时表示可用全部默认可见工具；写了则只有列表内的工具可被该节点调用。

`kb-retrieve`、`kb-query` 与 `kb-writeback` 在 `workdir`（知识树根目录）内直接调用知识树 CLI 与文件契约，不经 shell 拼接。节点的输入约定见 3.6。

### 2.3 模板

节点参数是字符串模板，`{{path}}` 从**上一个节点的输出**取值：

| 写法 | 含义 |
|---|---|
| `{{text}}` | 上一步输出的 `text` 字段 |
| `{{items.0.name}}` | 数组下标与嵌套字段 |
| `{{}}` | 整个上一步输出 |

第一版**没有表达式语言**：只有路径取值，不做运算。判断由 `condition` 节点承担。路径取不到值是**错误**而非空串——参数写错必须在运行时暴露，而不是安静地把空内容喂给模型。

`tool` 节点的 `args` 逐个字符串叶子做模板替换，其余标量原样传入；叶子本身仅由一个 `{{path}}` 构成时保留所取值的原生类型（数组、对象），以便把 `keywords` 这类数组直接传给工具参数。

## 3 执行语义

### 3.1 栈与推入

执行器维护一个待执行栈：

1. 栈里放入 `start` 节点；
2. 取出一个节点执行；
3. 按节点返回的端口，把它在该端口上的**所有下游节点**推入栈；
4. 节点返回 `port: null` 时该分支到此为止，不推任何下游。

条件节点的两个端口只有被选中的那个会推下游，未选中的分支因此自然终止——这就是分支的实现方式，不需要额外的「跳过」语义。

### 3.2 节点结果

节点执行返回 `{ port, output }` 或 `{ port: null }`。抛错即该节点失败，整次运行随之失败，错误信息带节点 id。失败的节点、已完成的节点都记一行运行记录。

### 3.3 环与死循环

图允许成环（这是循环图的表达方式），执行器用两道限制保证有限：

- 单个节点在一次运行中最多执行 10000 次；
- 同一节点**连续两次**收到完全相同的输入即判定卡死，立即失败。

运行结束但没有任何分支到达 `end` 节点时，判为失败并明确说明——图跑通了但没有产出。

### 3.4 LLM 节点

一次模型调用，不创建 Agent、不提供工具。`prompt` 与 `system` 先做模板替换。

每次 `flow.run` 建一条 `sessions.kind='flow'` 的隐藏会话，其消息链按 `prev_message_id` 顺序追加：调用前把链上已有消息原样作为前缀，再把本节点的 `system`、schema 要求与 `prompt` 依次落链，模型回复作为 `assistant` 消息落链并更新 `tail_message_id`。`kb-retrieve` 产生的 `assistant` 工具调用与 `tool` 结果同样落在链上。下游 `llm` 节点因此天然复用上游已读内容形成的前缀，命中缓存，不重复读取知识点正文；节点特有的指令放链尾，不改动已形成的前缀。

声明 `schema` 时，schema 作为输出要求写进系统消息，模型回答按 JSON 解析并做最小校验（必填字段存在、声明字段类型匹配、`additionalProperties: false` 时拒绝多余字段）。解析或校验失败**重试一次**（把失败原因告诉模型），仍失败则节点失败。

模型路由：`model` 字段缺省时用当前配置的默认模型，`provider` 同理；`maxTokens` 缺省 4096。

### 3.5 工具节点

按 `name` 从工具注册表取工具，用替换后的 `args` 调用，返回 `{ text, isError }` 作为输出。

工具节点的参数可声明 `tools` 白名单；白名单内的名字不存在的工具在运行时失败。

图执行不经过权限门：图是用户自己编辑的，执行等价于用户直接执行。工具调用传入的 `exec` 只带 `cwd`、`callId`、`store` 与 `isPlanMode`；会话、审批、用户提问、子代理等能力一律不提供，工具若依赖它们会自行返回不可用。

### 3.6 知识树节点

`kb-retrieve` 在一个有界循环里让模型调用白名单知识树工具完成树状检索，工具面由 agent 侧薄封装、底层是知识树 CLI 原语：

| 工具 | 底层调用 | 作用 |
|---|---|---|
| `kb_roots` | `explore.py roots` | 列出全部树根与规模 |
| `kb_children(path)` | `explore.py children <path>` | 展开已知节点的一层子节点 |
| `kb_search(query, top)` | `query.py <query> --top N --json` | 关键词召回 |
| `kb_read(path, section?)` | `explore.py read <path> [--section ...]` | 读节点正文或指定小节 |
| `kb_finish(summary)` | agent 侧结束信号 | 提交 `{q, keywords, pointPaths, path, section, writeKeywords, topPath}` |

模型自行决定选哪棵树、下探到哪一层、是否结合关键词召回，以及何时调用 `kb_finish`。整轮消息（系统指令、用户问题、每次 `assistant` 的 `tool_calls` 与对应的 `tool` 结果）顺序落在前景隐藏消息链上，后续 `llm` 节点直接共享这段前缀，包括已读的知识点正文。轮次上限 `data.maxRounds` 默认 8、工具调用总数上限 `data.maxToolCalls` 默认 16、单轮 `maxTokens` 默认 2048；触顶、模型空回复或调用出错时收敛并返回已收集内容，输出带 `truncated: true`，不让整条流失败。模型给出的路径须落在 `index/trees.json` 的已知节点集合内，越界路径被丢弃。输出保留全部输入字段，并补上 `q`、`keywords`、`pointPaths`、`path`、`section`、`writeKeywords`、`topPath`、`topSection`、`topContent`、`results`、`readPaths`、`truncated`，与下游 `judge_1`、`answer_1`、`writeback_1` 兼容。`data.system` 与 `data.prompt` 可覆盖默认检索指令与用户问题模板。

`kb-query` 取 `input.keywords`（字符串数组或空格分隔串），缺省时取 `input.q`，执行 `python3 tools/kb-index/query.py "<关键词>" --top N --json`，解析结果后读取排名第一的节点 md（`<目录>/<目录名>.md`，缺失时取首个 md）。输出保留全部输入字段，并补上 `keywords`、`results`、`topPath`、`topSection`、`topContent`。`data.keywords` 可给模板覆盖关键词来源，`data.top` 默认 3。

`kb-writeback` 按 `data.mode`（默认 `auto`，依 `input.verdict` 映射 `hit → questions`、`knowledge → knowledge`、`mystery → mysteries`）执行写回；`input.isMeta === true` 时跳过一切写回。输入路径只允许 `workdir` 内的相对目录，越界即报错。

| mode | 输入字段 | 写回动作 | 刷新索引 |
|---|---|---|---|
| `questions` | `q`、`section`、`path`、`keywords`、`writeKeywords`、`results` | 向节点目录追加 `questions.jsonl` 一行；若 `results` 中目标节点的 `keyword_hit` 不为 `true`，把 `keywords` 与 `writeKeywords` 合并去重后写入 `keywords.jsonl` | 有改动时是 |
| `knowledge` | `q`、`section`、`path`、`sources`、`keywords`、`writeKeywords`、`results`，以及 `node` 或 `appendSection` | 新建节点 md（四字段 front matter + 正文）或向既有节点 md 追加 `## section`；写 `references.csv`、`questions.jsonl`，并按同样的 `keyword_hit` 条件写 `keywords.jsonl` | 有改动时是 |
| `mysteries` | `q`、`context`、`path`（缺省 `gtrees`） | 追加 `mysteries.jsonl` 一行 | 否 |

`results` 由 `kb-query` 或 `kb-retrieve` 的 `kb_search` 提供，其中 `keyword_hit` 标记该节点是否由 `keywords.jsonl` 命中。命中来自关键词专门文件时只追加 `questions.jsonl`，不重复写关键词；命中来自正文等非关键词文件时，把问题词 `keywords` 与小节关键词 `writeKeywords` 合并去重，按 `section` 合并进该节点的 `keywords.jsonl`，使下次同类提问直接由关键词文件优先召回。

写回完成后输出保留输入字段并补上 `wrote`（相对文件路径清单）、`indexed`、`skipped`。`data.buildIndex` 可覆盖索引刷新（`auto` / `yes` / `no`）。`keywords.jsonl` 每行形如 `{"keywords": ["..."], "section": "..."}`，由知识树索引器纳入 FTS 与别名召回。

### 3.7 后台分支

回答用户和迭代知识库是两个输出通道，面向对象不同。前景分支负责给出用户回答，后台分支负责静默写回与索引刷新。

- 边声明 `background: true` 后，从该边进入的节点及其全部下游都归入后台；同一输出端口可以同时分出前景边与后台边。
- 执行器先把前景栈跑完：前景 `end` 的值即本次 `flow.run` 的输出，节点事件与 `flow-run-end` 只覆盖前景节点。前景失败时后台分支不启动。
- 前景成功后，后台分支由服务层另起一条 `flow_runs` 记录异步执行，不传事件回调、不阻塞 `flow.run` 返回；后台的节点输入输出与终态落在这条独立运行行中，失败不影响已交付的前景回答。后台分支使用不带消息链的调用上下文，不读写前景会话。

## 4 执行状态

### 4.1 表

| 表 | 内容 |
|---|---|
| `flows` | 图定义：`name`、`description`、`definition`（JSON 文本） |
| `flow_runs` | 一次执行：`session_id`（关联的隐藏消息链会话）、`status`（`running` / `succeeded` / `failed` / `cancelled`）、`input`、`output`、`error` |
| `flow_node_runs` | 一次执行里的每次节点执行：`node_id`、`node_type`、`seq`、`status`（`succeeded` / `failed` / `skipped`）、`input`、`output`、`error` |

运行行在开始前创建，节点行在每次运行结束后批量写入，都把值序列化成 JSON 文本。保存图定义时先校验再落库。

`kind='flow'` 的会话不出现在 `session.list` 及会话栏中，只作消息前缀缓存与追溯；按 `workdir` 解析或创建对应 workspace 后建立。

### 4.2 校验

保存与运行前都校验，一次返回全部违规：

- 节点 id 非空且不重复，类型存在；
- 边的两端节点存在，端口名属于对应节点类型的输入 / 输出列表；不能连进 `start` 或连出 `end`；
- 恰好一个 `start` 节点，至少一个 `end` 节点；
- 所有节点都能从 `start` 到达；
- 边的 `background` 字段存在时必须是布尔值；节点的 `stage` 字段存在时必须是 `retrieve` 或 `answer`。

## 5 接口

RPC 命令（`core/rpc/handlers/flow.js`）：

| 命令 | 参数 | 返回 |
|---|---|---|
| `flow.nodeTypes` | 无 | 全部节点类型的声明（无 run 函数） |
| `flow.list` | 无 | 图列表 |
| `flow.get` | `id` | 单张图（`definition` 已解析） |
| `flow.save` | `id?`、`name`、`description`、`definition` | `{ ok, violations? , flow? }` |
| `flow.validate` | `definition` | `{ ok, violations }` |
| `flow.delete` | `id` | 删除结果 |
| `flow.runs` | `flowId` | 该图的执行列表 |
| `flow.run` | `flowId`、`input` | 流式：节点事件 + `flow-run-end` + 最终结果 |

`flow.run` 是唯一的流式命令，只推送前景分支的事件，依次为：

```text
flow-node-start  { nodeId, nodeType, seq, input }
flow-node-end    { nodeId, seq, status, output | error }
flow-run-end     { status, output | error }
```

画布用这些事件给节点上色，不轮询数据库。

## 6 外部 HTTP 服务

`core/flow/kb-service.js` 为固定的 `kb-answer` 图提供独立 HTTP 监听，随 agent core 启动、在退出前关闭。它只暴露这一张图，不开放任意 flow 的执行；后台知识库迭代由图内的后台分支静默完成，外部只拿到当次答案与 `runId`。按 `runId` 可查询前台这次运行的节点级轨迹，用于查看工作流运作过程。浏览器打开根路径即可使用同一张图，页面是单文件 HTML，直接调用下面的 JSON 端点。

### 6.1 配置

配置真值是单文件 `user/kb-service.json`，与 `user/settings.json` 解耦；首次启动时由 `assets/user/kb-service.json` 播种。core 不设部署默认值，六个字段必须齐全且合法，缺失或非法时服务启动失败并在 launcher 日志记录，不影响主程序：

| 字段 | 含义 |
|---|---|
| `enabled` | 布尔值，是否启动监听 |
| `host` | 监听地址，默认配置为 `127.0.0.1`；当前无鉴权，不对局域网开放 |
| `port` | 监听端口，整数 `0..65535` |
| `queueLimit` | 等待队列长度上限，非正整数之外均合法（含 `0`） |
| `queueWaitMs` | 排队等待超时，毫秒 |
| `requestTimeoutMs` | 单次请求超时，毫秒，必须为正数 |

### 6.2 契约

| 方法与路径 | 请求 | 响应 |
|---|---|---|
| `GET /` | 无 | `200` 自包含 HTML 问答页（`/index.html` 等价） |
| `GET /healthz` | 无 | `200 {"ok":true}` |
| `POST /v1/kb-answer` | `{"q":"..."}` | `200 {"answer","followUps","usedPoints","runId"}` |
| `GET /v1/kb-answer/runs/<runId>` | 无 | `200 {"runId","status","nodes"}` |

轨迹端点只接受数字 `runId`，且只返回属于 `kb-answer` 图的前台运行及其节点记录（`nodeId`、`nodeType`、`seq`、`status`、`input`、`output`、`error`）；后台写回是独立运行行，不在其中。请求正文上限 64 KiB。错误统一返回 `{"error":"..."}`：`400` 参数错误或非对象 JSON、`404` 未知路由或运行不存在、`413` 正文过大、`429` 队列满或排队超时、`500` 流程执行失败、`503` 服务关闭中、`504` 单请求超时。

### 6.3 并发与超时

请求通过串行队列逐个执行，避免后台写回并发改动同一棵知识树和索引。请求超时后向客户端返回 `504` 并取消对应 `flow_runs` 行，但队列槽位保留到该次流程真正结束，保证前一次写回不会与下一次交错。

## 7 界面

`ui/web/flow-canvas.js` 是原生 JavaScript 画布，不依赖 React，不使用构建步骤。它不是独立页面，也没有单独 HTML：入口是侧栏按钮，画布是运行时创建、挂在 `document.body` 上的覆盖层，与项目其它面板同一种形态。

- **占位**：打开时铺满**左侧会话栏之外的整个窗口**，覆盖中间视口与右侧上下文面板；会话栏自动折叠，关闭时恢复它原来的折叠状态（用户自己折叠过的不会被误展开）。
- **属性面板**：按节点类型的 `fields` 生成表单；`enum` 生成下拉，`object` / `array` 生成 JSON 文本域，其余按类型生成输入框；另可选节点的 `stage` 阶段分组。
- **阶段分组**：画布按 `stage` 绘制分组底框与标题（「知识检索与写回」「用户回答」），只影响可读性，不影响执行。
- **列表栏**：画布内部最左侧的流程图列表，新建与切换。
- **连线属性**：选中连线可勾选「后台分支（静默执行）」，后台连线画成虚线。
- **运行**：输入 JSON 后运行，前景节点按事件依次标成运行中 / 成功 / 失败 / 跳过，底部显示前景结果或错误；后台分支不上色也不出现在结果里。

## 8 测试

`test/flow.test.js` 覆盖：模板取值与缺失路径报错、纯占位参数的原生类型保留、校验的全部违规路径与端口方向、执行器的推入与分支终止、失败传播、环检测、LLM 节点的模板与 schema 重试、工具节点的白名单与参数替换、知识树节点的树状检索循环/关键词召回解析与三种写回模式、消息链前缀共享与后台分支隔离、服务层的保存校验与运行记录落库，以及外部 HTTP 服务的配置校验、浏览器页面、串行队列、健康检查、超时取消与按 `runId` 的节点级轨迹查询。
