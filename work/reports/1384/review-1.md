---
task: "1384"
pass: 1
at: "2026-12-23T07:03:28.557Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/remote-checks-fail-because-the-git-bundl
state: ok
tree_identity: "ee521e442f:"
---
## Verdict

`needs some work` — auto-gc is detached/unbounded, timeout sizing ignores packed objects, and gc may prune unreachable objects.

## Relevance

`still relevant` — the 120s bundle timeout and loose-object accumulation are real; the mirror/incremental path already shipped on `main`, but timeout and packing still need this fix.

## Evidence

No UI shots apply (`shots: skipped`). Report source `ae5324bc` matches the reviewed code tree; later commits touch only the task/report files.

## Bugs

- **Class: backgrounded command timeout bypass** — `src/server/remote-validation.ts` (`git gc --auto` at line 3181) detaches into the background by default (`gc.autoDetach=true`; verified locally: returns in 0.05s with “Auto packing the repository in background”). The `runLocal` timeout and exit-code check cannot bound or observe the packing, and the background repack runs concurrently with `git bundle create`, racing with loose-object/pack deletion. Use `--no-detach` (and `--quiet`) so packing completes and is timed/failed before bundling.
- **Class: object-size timeout budget ignores packed objects** — line 3177 parses only loose `size:` from `count-objects -v`. After gc packs the 2.19 GiB loose database, `size` drops to ~0 while `size-pack` stays large, so `bundleTimeoutMs` reverts to 120s on the next run — the reported failure returns. Use `size + size-pack` (both KiB). Also, a failed/timed-out `count-objects` (its 10s limit is tight on a busy host) is silently parsed as 0 and falls back to 120s.
- **Class: unintended pruning in maintenance** — `git gc --auto` runs gc with default `gc.pruneExpire`, so it can prune unreachable objects older than two weeks, contradicting the task note “Do not … prune unreachable objects.” Pass `--no-prune` (or `gc.pruneExpire=never`) while still packing.
- **Class: blank diagnostic on maintenance failure** — line 3185 returns `tail(maintenance.output)` with no fallback; a nonzero exit with empty output produces `git bundle failed: ` with no words — the same no-output defect class this task fixes for bundle creation. Add an exit-code fallback and elapsed seconds on the packing timeout.

No further findings of this class were found after grepping: `bundleRepo`/`prepareCandidateUpload` callers, `defaultRemoteExec` overrides, `scripts/remote-runner/validate.sh`, `src/server/pre-review-remote-gate.ts`, `justfile`, and `src/ui-app/tests/remote-validation.test.ts`.

## Edge cases

- First run sizes before packing; subsequent runs see only `size-pack` (see bug).
- Concurrent validations share the worktree object store; detached gc outlives the command.
- Legacy `incrementalUpload: false` and no-mirror paths still use the same `bundleRepo`.

## Suggestions

- Add a `bundleRepo` integration test covering timeout wording and packed-repo timeout sizing; current tests exercise only the pure helpers.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

