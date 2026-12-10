---
task: "1331"
pass: 1
at: "2026-12-10T07:43:50.568Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/make-host-dependent-tests-independent-of
state: ok
tree_identity: "8bcda2153:"
---
## Verdict

`needs some work` — Server preflight reports merge conflicts in `src/core/cross-process-slots.ts` and `src/ui-app/tests/local-resource-gates.test.ts`; sync with `main` before close-out.

## Relevance

`still relevant` — Host-global registry, slot-pool, and load-sensitive debugger fakes remain a real close-out flake source; seams and isolation match the spec.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `src/commands/servers.ts`, `ServersCommandDeps` callers, `registeredServiceRows` / `src/server/routes/servers.ts`, `acquireCrossProcessSlot` and `pollMs` callers, `servers-command.test.ts`, `debugger-integration.test.ts`, `local-resource-gates.test.ts`, branch diff for bare `node`/`npm`/`npx`.

## Edge cases

- First acceptance criterion (pass while another `repoos check` and live registered server run) was not demonstrated end-to-end; engineer relied on isolation-by-construction and 20× loops without concurrent gate load. Code paths look correct (`listRegistry` / injected `listServices`, `REPOOS_LOCAL_CHECK_SLOT_HOME`, `sh` fake).
- `pollMs: 10` only in multi-acquire tests; production default 500 ms unchanged — fixes queue-poll flake without widening vitest timeouts.
- Handoff flagged “visible UI, no screenshots”; diff is tests plus optional deps only — no UI routes or shots required.
- Engineering report source SHA `b6f6bbac` lags review lock `8bcda215` (bookkeeping commits only); implementation matches the quoted diff.

## Suggestions

- After `repoos sync 1331`, rerun the three targets once under real concurrent `repoos check` + registered server to close the first AC gap.
- Resolve merge conflicts keeping both `main`’s slot changes and this branch’s `pollMs` / `REPOOS_LOCAL_CHECK_SLOT_HOME` setup.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

