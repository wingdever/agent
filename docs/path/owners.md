# Owners and write sets

This file is the coordination contract for parallel work. It is not a
replacement for `AGENTS.md`; repository-wide rules still apply.

## Roles

- **integration owner** — merges branches, resolves shared files, runs the gate,
  and owns the generated indexes. One role, one queue at a time.
- **lane owner** — owns one lane's path set and its contract tests. A lane can
  have several workers, but only one person approves its path set.
- **storage owner** — the single writer for schema and storage APIs.
- **contract owner** — the lane owner who froze the contract; changes to a frozen
  contract need this owner's approval before implementation.

Roles, not GitHub handles, are used here so agent and human workers can take the
same lane without editing this file.

## Shared single-writer zones

These paths are written by one role or by append-only integration. A lane must
not edit them directly.

| Path | Writer | Mode |
| --- | --- | --- |
| `core/index.js` | integration | append one registration block at the tail |
| `core/storage/schema/*.js` | storage | single writer; domains append one fragment |
| `core/storage/schema/index.js` | storage | append one fragment at the tail |
| `package.json`, `pnpm-lock.yaml` | integration | dependency changes only |
| `ui/web/features.js` | ui lane | append-only view/init/boot entries |
| `docs/path/feature_list.json` | integration | generated; never hand-edited |
| `docs/path/features/manifest.json` | integration | metadata only |
| `docs/path/owners.md`, `docs/path/contracts.md`, `docs/path/tasks/**` | integration | process files |
| `scripts/verify/**`, `scripts/docs/**`, `scripts/graph/**` | integration | gate and generators |
| `README.md`, `docs/path/README.md` | integration | navigation and top-level claims |

`proxies/lark/actions.js` is a facade: adding an action domain touches it once,
then work stays inside `proxies/lark/actions/<domain>.js`.

## Lanes

The path sets are ownership defaults, not permission to edit every file below
them. A task packet still declares a narrower path set.

| Lane | Write set | Contracts | Typical work |
| --- | --- | --- | --- |
| A profile / runtime | `lib/agent-profile/**`, `core/agent.js`, `core/subagent-runtime.js`, `agents/**`, `assets/agents/**`, `docs/agents/**` | C0 | resolver, snapshot, sub-profile derivation, profile UI data |
| B tools / skills | `tools/**`, `core/tools/**`, `core/skills/**`, `core/mcp/**`, `core/lsp/**`, `core/browser/**`, `docs/tools/**` | C1, C5 | tool packs, tool whitelist, skills, MCP reconnect |
| C channels | `channels/**`, `docs/accounts/channels/**` | C2, C3, C4 | inbound policy, projectors, session binding, new channel type |
| D proxies / accounts | `proxies/**`, `accounts/**`, `docs/accounts/proxy.md` | C2, C3 | Lark action domains, OAuth refresh, error classification |
| E ui / mobile | `ui/**`, `apps/mobile/**`, `docs/ui/**` (except protected `docs/ui/ui.md`) | C0, C3, C8 | web views, Flutter skeleton, server address book |
| F collaboration / protocols | `core/team/**`, `core/workflow/**`, `core/flow/**`, `core/jobs/**`, `core/schedule/**`, `core/a2a/**`, `core/acp/**`, `lib/acp-bridge/**`, `acp-bridge.js`, `docs/flow/**` | C1, C3, C4, C5 | team tasks, workflow nodes, A2A/ACP lifecycle |
| G docs / ops | `docs/<area>/**` except `docs/path/**`; `docs/path/features/<domain>.json`; `scripts/**` except `scripts/verify/**`, `scripts/docs/**`, `scripts/graph/**` | C7 | module docs, feature-domain updates, doctor, deployment scripts |

Protected files from `AGENTS.md` (`data-struct.md`, `ui.md`) stay read-only for
every lane.

## Rules

1. **A task declares a path set before coding.** Copy
   `docs/path/tasks/TEMPLATE.md`; do not start from an empty brief.
2. **A lane owns its files; the integration owner owns the seams.** If a task
   needs a shared single-writer file, it submits an integration request with the
   exact added lines, not a cross-lane patch.
3. **Append-only means append only.** Do not reorder or reformat registration
   blocks while adding to them.
4. **Frozen contracts do not change inside a feature branch.** Open a contract
   change first, with its owner and test update; then rebase the feature work.
5. **Generated files are not edited.** Run `npm run features` and commit the
   regenerated `docs/path/feature_list.json`; `npm run verify` rejects drift.
6. **One task, one worktree, one branch.** Use `git worktree` rather than
   switching the shared tree between lanes.
7. **The integration queue is serial.** Merge one lane, run `npm run verify`,
   then take the next. Do not batch merges and verify at the end.

## Before opening a lane

- The lane's contracts in `docs/path/contracts.md` are `frozen` or explicitly
  scoped as `partial` for this task.
- The task packet names its path set and any shared file it expects to touch.
- `npm run verify` passes on the integration base SHA.
- The lane has an owner and a rollback owner.

If any of these is missing, the task is not ready to leave the intake queue.
