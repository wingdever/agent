# Tasks

One task packet per branch. The packet is the contract between the lane owner
and the integration owner; it is written before code and updated only when the
scope changes.

## Naming

`docs/path/tasks/<lane>/<slug>.md`, for example
`docs/path/tasks/B/tool-json-query.md`. Lane letters follow
`docs/path/owners.md`. Keep the packet in the branch and merge it with the
task; it is small and gives the merge a readable intent record.

## Lifecycle

1. **Intake** — copy `TEMPLATE.md`, fill path set, contracts, acceptance and
   rollback. If a shared single-writer file is needed, describe the exact
   append request; do not edit it yet.
2. **Ready** — integration owner confirms the base SHA and contract state.
3. **Build** — create a worktree from the base SHA, work only inside the path
   set, run focused tests.
4. **Self-verify** — run `npm run verify` on the branch; attach the command and
   result to the handoff.
5. **Merge** — integration owner merges one packet at a time and reruns
   `npm run verify`.
6. **Close** — record follow-ups as new packets, not as unstated TODOs.

## First two pilots

Use these to test the packet flow before opening 4–6 lanes:

- **B — new tool pack**: write only `tools/<pack>/<tool>/**` plus its test; no shared
  file. This tests a lane with a clean path set.
- **C — inbound policy module**: write `channels/inbound/<module>.js` and its
  test, plus one append-only integration request for the pipeline hook. This
  tests the shared-file request path without touching a single-writer zone.

Do not start A/E until C0 is scoped, or F until C3/C4 are scoped in
`docs/path/contracts.md`.

## Rules

- A packet with no explicit non-goals is not ready.
- A packet that touches a shared single-writer file without an integration
  request is not ready.
- A packet may narrow its path set during work; widening it needs a new review.
- `TEMPLATE.md` is a form, not a task. Do not put live work in it.
