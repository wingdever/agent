# features

能力清单的源文件按域拆分：`core-runtime / tools / orchestration / policy-storage / ui / quality`。

- 改能力状态只改对应域的 `.json`。
- 不要手改 `../feature_list.json`；它是聚合索引，由 `npm run features` 生成。
- 合并前 `npm run verify` 会跑 `features-check`，聚合文件与源文件不一致就失败。
