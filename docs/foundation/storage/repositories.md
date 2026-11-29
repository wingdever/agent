# storage repositories

## 边界

`core/storage/store.js` 仍是唯一连接 `pg-micro` 的入口，负责：

- 连接、schema 执行与底层原语 `_serial / _nextId / _get / _list / _create / _update / _delete`；
- `run(op)` 兼容分派；`OPS` 表本身在 `repositories/op-map.js`。

workspace、会话树、compaction、tool-result prune、token anchor、subagent 关联
与 tools/skills 注册表都已迁出，Store 只保留同名 facade。

域表、行映射与 CAS 语义归 `core/storage/repositories/<domain>.js`：

| repository | 表 | 入口 |
|---|---|---|
| `workspace` | `workspaces`，以及删除时对会话树的级联 | `store.repos.workspace` |
| `conversation` | `sessions`、`session_forks`、`turns`、`steps`、`messages`、`calls`、`contents`，以及 surface 投影 | `store.repos.conversation` |
| `compaction` | `compactions`、`session_seq_counters` | `store.repos.compaction` |
| `context` | `tool_result_prunes`、`token_anchors` | `store.repos.context` |
| `subagent` | `subagents`、`subagent_prompts`、`subagent_settles` | `store.repos.subagent` |
| `registry` | `tools`、`skills`、`tool_skills` | `store.repos.registry` |
| `jobs` | `user_jobs`、`jobs`、`job_owners` | `store.repos.jobs` |
| `team` | `team_tasks` | `store.repos.team` |
| `schedule` | `schedules` | `store.repos.schedule` |
| `a2a` | `a2a_instances`、`a2a_contexts`、`a2a_tasks`、`a2a_messages` | `store.repos.a2a` |
| `flow` | `flows`、`flow_runs`、`flow_node_runs` | `store.repos.flow` |

`goal` 的 `goal_changes` 事件表由 `core/goal/store.js` 自持，已经符合
“域模块拥有表与行形状、Store 只提供原语”的 repository 判据，不再复制一份。

## 兼容层

`store.run("job.create", …)` 等旧 op 名保留，内部转发到对应 repository。
调用方可以继续使用 `run`，新代码可以直接注入 repository；等所有调用点迁移后，
再按域删除 `OPS` 中的兼容项。

## 开发期 schema

当前处于开发阶段，没有旧库兼容层，也没有迁移账本。`core/storage/schema/`
里的 DDL 就是唯一结构：启动时直接执行 `CREATE TABLE IF NOT EXISTS`。

修改表结构时：

1. 直接改 `core/storage/schema/<domain>.js`；
2. 删除旧的 `data/store.db`，让新结构从空库建立；
3. 不写 `ALTER TABLE` 兼容语句，不保留双写或回填逻辑。

如果确实需要保留某次本地数据，先在代码之外导出，再重建库；项目本身不承担迁移。
