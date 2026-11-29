# <task title>

## Ownership

- lane: <A-G>
- owner role:
- rollback owner:
- base SHA:
- branch / worktree:

## Scope

- path set:
  - `<path>`
  - `<path>`
- shared single-writer files:
  - none
  - or: `<path>` — append-only integration request below
- contracts: `<C0 / C1 / ...>`
- dependencies: `<other task / contract / none>`

## Integration request

Only fill this when a shared file must change. Name the exact insertion point
and the lines to append; the integration owner applies it.

```text
file:
insert after:
append:
```

## Acceptance

- behavior:
- tests:
- docs:
- generated artifacts:
- explicit non-goals:

## Verification

```bash
npm run verify
```

Record the result and any focused command:

```text
result:
```

## Rollback

- revert:
- data / schema impact:
- follow-up packet:
