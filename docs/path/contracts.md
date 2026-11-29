# Contract state

This table is the lane-opening checklist. It records what is already frozen,
what is only partially covered, and which tests prove the current shape.

States:

- **frozen** — the shape is stable; a change needs the contract owner and a
  contract-test update before feature work rebases onto it.
- **partial** — the shape is documented and tested, but a known central piece
  is still being split or lacks an automated check. A lane may start inside the
  covered part; the open part needs its own task.
- **convention** — a naming/document rule, enforced by review rather than an
  automated schema check.

| Contract | State | Owner | Evidence | Open part |
| --- | --- | --- | --- | --- |
| C0 Profile / snapshot | partial | A | `test/lib/agent-profile.test.js`, `test/core/system-prompt.test.js` | mobile RPC consumer and field list freeze (task 0.6) |
| C1 Module registry | frozen | B / F | `test/core/rpc/discovery.test.js`, `test/scripts/verify.test.js` | none for directory discovery; new domains follow the scanner |
| C2 Slot contracts | frozen | C / D | `test/channels/contract.test.js`, `test/proxies/contract.test.js` | none |
| C3 Events / results | partial | C / F | `test/channels/inbound/pipeline.test.js`, `test/channels/feishu/projector.test.js` | no single registry scan for every event type |
| C4 Timeouts / retries | partial | C / F | `test/channels/contract.test.js`, `test/accounts/outbound/queue.test.js` | budgets still live per module; no centralized budget check |
| C5 Storage | frozen | storage | `test/core/storage/schema-fragments.test.js` | dev-only single writer; migrations intentionally absent |
| C6 Naming / IDs | partial | integration | `test/scripts/verify.test.js` | registry names are checked; RPC/proxy action names rely on review |
| C7 Docs | convention | G | — | six-section module docs and ADR rules are review-only |
| C8 Delivery / merge | frozen | integration | `test/scripts/parallel-contracts.test.js`, `test/scripts/process.test.js` | CI/PR gate lives in `.github/workflows/verify.yml` |

## Opening rules

- A and E may start resolver/UI work while C0 is `partial`; they must not add a
  Profile field or mobile RPC dependency without the 0.6 packet.
- C, D and F may use existing event/error types while C3 is `partial`; adding a
  new event type or error reason needs a contract-first change.
- C and F may use existing budgets while C4 is `partial`; a new timeout value
  goes into the shared budget/config owner, not a private module constant.
- B, C, D and F may start because C1 and C2 are `frozen`.
- G may start on docs/ops; it must not rewrite `docs/path/` indexes.

`npm run verify` runs `scripts/verify/process-check.js`, which checks that every
test file referenced here exists and that this table still has C0-C8.
