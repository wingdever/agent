# storage

## 范围
会话与数据的持久化。

## 结构

- `store.js`：连接管理、事务串行链、底层原语、兼容 `run(op)` 分派。
- `repositories/`：按域拆出的表访问与行映射；见 `repositories.md`。
- `schema/`：按域拆分的 DDL 片段，当前结构即唯一结构；开发期改结构直接改 DDL 并重建库。
