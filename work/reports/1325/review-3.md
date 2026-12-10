---
task: "1325"
pass: 3
at: "2026-12-09T22:14:44.906Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/failed-close-out-state-is-confusing-stra
state: ok
tree_identity: "f2eac3858:6ae741e257"
---
## Verdict
`needs some work` — A stray 194-line `.repoos-check-1325.log` is committed at the repo root and would land on main; remove it with `git rm` and re-hand-off.

## Relevance
`still relevant` — On main the stray pill still sits in the drawer action row and the card offers only Fix, and this branch changes both.

## Evidence
None

## Bugs
- **Class: stray generated artifact committed** — `.repoos-check-1325.log` (+194 lines, repo root, tracked in `git ls-files`) is a check-run log, not source. `.gitignore` has no rule for it, so close-out would merge it into main.

No further findings of this class were found after grepping: `git ls-files` for root-level logs and `repoos-check` names (only `work/*.md` task files match); `.gitignore` for `*.log` and `.repoos-check*` (no match); the diff's 22 other files (all source, tests, or `work/1325-*.md` and `work/reports/1325/` bookkeeping).

## Earlier passes
Pass 2 findings are fixed in this tree: drawer Retry, pill placement and main-changed hint now have tests (`task-drawer-landable.test.ts`); server `failureMainSha` capture and readback are tested (`close-out-reason.test.ts`); `updateJob` clears `failureMainSha` on leaving `failed` (`integration-job.ts:617`); `getIntegrationJobs` only runs git when a failed job carries a tip (`routes/tasks.ts:4860`); declared 375px drawer shot exists.

## Edge cases
- Route `getIntegrationJobs` is now async; `server.ts:4843` awaits `router.dispatch`, so this is safe.
- Card Retry requires `reviewReady` (green verdict + landable); drawer Retry requires only `landable`. Spec says "otherwise landable", so the two surfaces differ slightly.
- Any main commit, including RepoOS bookkeeping, sets `mainChangedSinceFailure`. Matches the spec wording but will show often.
- If `rev-parse` fails at failure time, `failureMainSha` is unset and the hint never appears. This fails silently, which is acceptable.
- Bare `node`/`npm`/`npx` in `package.json` (`test`) and `justfile` (`test-node`) predate this branch; the diff adds none.
- Layout at phone and desktop widths is not verified. Tests cover text and state, not wrapping.

## Suggestions
- Re-capture all three declared shots on HEAD `a61a7cad`. The handoff captures are for `6ae741e257`, and `DoneErrorCard` markup and CSS changed after capture. This is stale evidence only, not a blocker.
- The Fix button lost its red `.done-error-fix` styling (CSS block deleted, class now only on `.btn`). Retry-primary hierarchy may be intended, but confirm it on the re-capture.
- Badge reads "Close-out failed" for every non-handoff failure and does not name the failing stage. If the criterion "matches the failing stage" is meant literally, add the stage.

## Verdict
`needs some work` — A stray 194-line `.repoos-check-1325.log` is committed at the repo root and would land on main; remove it with `git rm` and re-hand-off.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

