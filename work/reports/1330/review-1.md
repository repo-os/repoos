---
task: "1330"
pass: 1
at: "2026-12-10T05:27:09.470Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/scoped-check-misses-tests-that-read-comp
state: ok
tree_identity: "c014639cf:"
---
## Verdict

`good to go` — Scoped selection adds a documented basename text union; AC met, `#1319` regression path covered.

## Relevance

`still relevant` — Vitest `--changed` still ignores `readFileSync` edges; this addresses the root cause #1319 only patched.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `scripts/select-test-files.mjs`, `scripts/run-tests.mjs`, `src/ui-app/tests/changed-test-safety.test.ts`, `user-docs/check.md`, repo-wide `testsReadingChangedFiles`/`sourceNeedles` callers, `resolveTestSelection`, and bare `node`/`npm`/`npx` in the diff.

## Edge cases

Tests that build paths with variables (e.g. `page-height-browser.test.ts` lists `IntegrationStatusBar` but not the literal `IntegrationStatusBar.vue` string) remain out of scope; `user-docs/check.md` documents that. Changing only a short-stem non-generic file under four characters requires `parentdir/basename` in the test text. Extra suites may run when unrelated tests mention the same basename (acceptable union cost).

## Suggestions

None

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

