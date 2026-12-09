## TL;DR

Cancel on a stalled close-out check now actually stops it. The merge-gate check in `src/server/integration-orchestrator.ts` registers a cancel handle with `TaskCheckManager`, kills the running process group through the existing `runProcess` cancellation path, and refuses to start a fallback retry once a cancel has been requested. Four review passes were needed because each one found a different ordering hole between the child process, the visible check record and the gate's control flow. Final verdict: `good to go`, merged as `796774704a1c132cb589ac27436d0ffb0cb6e630`.

## Outcome

Before this change, clicking "cancel stalled check" during a close-out did nothing: only the handoff path called `setCancel`, so `TaskCheckStore.cancel` could only refuse, and the API answered in milliseconds while checks kept running. The fix wires the close-out `merge-gate` check into the same cancellation contract the handoff check already used:

- `checkHandle.setCancel` sets a `checkCancelRequested` flag and waits for the active `rawCheck` process before finalizing the visible check run.
- `rawCheck` includes that flag in its `isCancelled` predicate, so `runProcess` sends SIGTERM (then SIGKILL) to the process group as it already does for timeouts and stop-MTD.
- The flag is checked before every subsequent spawn, so a cancel landing in the gap between fallback attempts does not start the next one, and the staleness-recovery `bun run build` honours it too.
- After `runGatePass` returns, a `gateCancelled()` check prevents a child that exited zero just as cancellation arrived from being treated as permission to continue validation.
- A cancelled result is recorded as cancelled and leaves the task in `review`; existing refusal strings in `TaskCheckManager.cancel` already explain, in plain words, when no check is running, when there is no safe handle, or when shutdown can't be verified — so no UI work was needed, matching the task's "make the existing button work" constraint.

A test (`src/server/__tests__/task-check-cancel.test.ts`) covers a `merge-gate` task-check run: the run stays live while the cancel callback is pending, becomes terminal only after stop confirmation, and returns the plain-language result "The merge-gate check stopped and was recorded as cancelled."

## Process stats

- **Created → done:** 2026-12-07T01:43:15Z → 2026-12-09T08:45:39Z (55h 2m 24s). Actual engineering window: 2026-12-09T04:03:44Z (moved to `active`) → 08:45:39Z, 4h 41m 55s.
- **Engineering rounds:** 3 recorded (Round 1 04:28:42Z, Round 2 06:04:43Z, Round 3 08:05:19Z), all one engineer session.
- **Review passes:** 4 — passes 1–3 `needs some work`, pass 4 `good to go`.
- **Engineer:** agent `codex`, model `gpt-6-luna`; one session, started 2026-12-09T04:03:52.443Z, elapsed 7545s, 65,028,223 tokens. Cost not recorded. No engineer restart or swap is recorded.
- **Reviewers:** agent `reviewer`, model `composer-2.5`, four session starts (04:28:49Z, 05:50:29Z, 06:04:49Z, 08:04:22Z) with elapsed times 72s, 72s, 119s, 65s. Cost and tokens not recorded.
- **Routing:** four `Model router (jev)` sessions (00:00:45Z order: 04:28:45Z, 05:50:20Z, 06:04:45Z, 08:04:18Z), elapsed 0s/1s/0s/0s, model recorded as unknown.
- **Close-out gate:** completed in 672s.
- **Change size at handoff:** 8 changed paths; shots skipped on all four reviews because no capture target glob matched.

## What went wrong

**Three consecutive review rejections, each a distinct cancel-ordering bug.** Pass 1 found `setCancel` could return success (or a 409 "could not verify") before `checkHandle.done(null)` cleared `run.running`, and that the staleness-recovery build's `isCancelled` only consulted job cancellation, not the new flag. Pass 2 found the callback called `finishCheck(null)` unconditionally — so on an unverified shutdown the visible run was terminalized while the gate still consumed the resulting `code === null` as a pass and kept validating, the exact opposite of "stop the check." Pass 3 found that after `runGatePass` returned only `checkRes.cancelled` was consulted, not `checkCancelRequested`, so a cancel with no in-flight process could record success while the gate proceeded to `finishCheck(checkRes.status)` on a zero exit. This was fixed by `gateCancelled()` plus guards at the scoped-retry entry; pass 4 confirmed.

**Serialized-fallback wait escalated by the watchdog.** At 05:37:08Z the watchdog flagged a check wait — "waiting for serialized local fallback (1 ahead, position 2)", exceeding the handoff deadline for 30m — and cleared it at 05:48:26Z when the check recovered. No human action was needed.

**Two stalls on undelivered queued messages.** At 05:21:39Z the CTO nudge reported 5m without worktree activity; the queued message stayed undelivered for 3m and the turn was ended deliberately so it would be delivered (05:24:48Z). Later, at 07:39:56Z, a message was flagged overdue after 60m without delivery.

**One failed handoff.** At 07:53:25Z handoff failed at the review step: `Engineering report draft is missing: .repoos/engineering-report-drafts/1313.md`. The engineer then supplied the missing draft (body updated 08:02:26Z) and re-entered review at 08:04:08Z, where pass 4 passed.

**Orphaned run processes.** Around 07:13Z, four orphaned processes were reaped — `muse --version` (pids 6884, 7110, 7411) and a `curl` fetch (pid 7414), all with 0–2s CPU.

**Report/SHA drift.** Reviewers repeatedly noted the engineering report targeted a slightly older tree than HEAD (pass 1: report `04abffb6` vs HEAD `119f5a3`; pass 2: `6f3485b` vs `0d1487d`; pass 3: `6f3485b` vs `792d606`). Treated as docs-only and non-blocking at pass 3, but pass 4 still flagged the report as stale relative to the final `gateCancelled` fix.

## Learnings

- **Cancellation must be a distinct terminal result carried through retry logic, not a kill of the current child.** A callback that only SIGTERMs the running subprocess still lets the gate start the next fallback attempt when the cancel lands between spawns. Persist the request flag for the lifetime of the check and test it before every spawn, including the staleness-recovery build. Worth folding into `docs/` guidance on check cancellation.
- **Two lifecycles, one verdict.** The OS child and the `TaskCheckManager` run record terminate independently. Success requires (a) marking the run terminal only after shutdown is confirmed, and (b) re-checking the request *after* awaiting the process, at the boundary where its result enters control flow — otherwise a child that exits 0 a moment after the request is read as a green gate.
- **Gate-level state, not just process-level flags.** Guards inside the process runner do not protect the code after `runGatePass` returns. Any "stop" signal needs an explicit check on the consumer side too (`gateCancelled()`); this was the pass-3 miss.
- **Test the production path, not a mock that does the work for you.** All four reviewers asked for an orchestrator-level test of the real `setCancel`; the existing test calls `run.done(null)` inside the mock callback, so it can't catch the `activeCheck`/`finishCheck` ordering bugs that took three rounds to find. This belongs in the check-cancellation test guidance and is the single most reusable lesson from this task.
- **Handoff requires the engineering report draft on disk** (`.repoos/engineering-report-drafts/<id>.md`) before requesting review; its absence fails handoff at the review step rather than at commit.

## Follow-ups

None recorded — no follow-up tasks were filed against this work. The reviewers' standing suggestion, an orchestrator-level test exercising production `setCancel` without `done` inside the mock, remains unfiled.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
