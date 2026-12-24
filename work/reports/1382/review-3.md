---
task: "1382"
pass: 3
at: "2026-12-23T08:25:52.594Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/repeated-identical-close-out-failure-mus
state: ok
tree_identity: "3ea6bcda21:3ea6bcda21"
---
## Verdict
`needs some work` — Close-out identity and handback fallback still miss repeated gates; blocker detection re-fires or misses real cases.

## Relevance
`still relevant` — #1381 fixed the specific secret-scan defect, but repeated close-out gate failures and repeated engineer blockers still need escalation.

## Evidence
Handoff verification (06:56Z) recorded a loading-state capture (`[aria-busy="true"]`) at `/work?shotState=toast:taskNeedsInput`; the PNG is a skeleton, and that fixture seeds an unrelated task-created toast, not either new needs-input label. The later auto shots (08:18Z) declare route `/` but show `/work`; desktop shows the board without the new copy, phone shows a loading shell. No usable visual proof of the new labels.

## Bugs
- **Class: stale failure identity** — `src/server/integration-orchestrator.ts:1710` reads `previousFailure.reason`, but nested `beginRetryAttempt` calls (2014, 3513, 3566, 3900, 3914, 3969) overwrite it with fallback/scoped/progress markers. On the normal self-host path the prior reason becomes `"global repoos check failed — retrying with bun run repoos"`, so repeated gate detection never fires and the repair loop continues.
- **Class: fallback handling** — `integration-orchestrator.ts:1725-1748`: if `withMainCheckout` returns false (lock timeout) or `patchTaskFile` throws, `repeatedGateSurfaced` stays false and `onRecorded?.()` still schedules the repair handback, clearing the retry stop.
- **Class: repeated-blocker episode scoping** — `src/server/task-watchdog.ts:206` only recognizes exact `· needs_input` lines. Watchdog escalation writes `watchdog: escalated to needs_input` and dismissal writes `needs_input (...) dismissed`, so after a watchdog flag is dismissed the old report pair remains and the CTO re-flags immediately (verified helper still returns the old blocker).
- **Class: blocker classification** — `task-watchdog.ts:211-229` requires 60% whole-message word overlap over 240-character truncated text. #1379's final adjacent reports both say `**Blocker:** the secret scan fails closed...` but overlap is 0.41, returning null; `blockerLanguage` also misses `fails`/`failing`/`broken`.
- **Class: escalation guard ordering** — `src/server/cto-monitor.ts:282` checks only `!isRunning` before `decideIdleNudge`'s handoff/review/remote/message guards. `isRunning` is false during server-side handoff finalization (`agents.ts:6638`), so old blocker reports can flag needs_input mid-handoff.
- **Class: acceptance-criteria test coverage** — `gate-retry.test.ts` tests only the signature helper; no test exercises `failOrReconcile` setting needs_input and suppressing handback. `task-watchdog.test.ts` tests only the helper, and CTO tests omit dismissal and handoff-guard cases.

No further findings of this class were found after grepping: `close-out-repair.ts`, `integration-job.ts` (`enqueue`/`updateJob`), all `beginRetryAttempt` callers, `cto-monitor.ts` guards, `task-watchdog.ts` escalation/alreadySurfaced, `needs-input-dismiss.ts`, `needs-input.ts`, `notifications/reasons.ts`, `needs-input-ui.ts`, `commands/watch.ts`, `driver-brief.ts`, and their tests.

## Edge cases
- The engineering report is stale: its source commit `91bae52` differs from reviewed HEAD `3ea6bcda`; its test and rationale claims are not evidence for this tree.
- New reasons remain absent from `DIAGNOSABLE_REASONS` in `src/server/debug-tldr.ts`, so Debugger one-liners will not cover them.

## Suggestions
- Add integration tests for the orchestrator repeated-gate path, watchdog escalation, post-dismissal behavior, and in-flight handoff suppression.
- Re-capture evidence on a fully loaded task drawer using the actual new reason; the current captures do not show either label.

## Automated verification

- Browser console-error check (handoff evidence): **failed** — Handoff browser verification recorded 1 blocking issue(s): [missing-target] Repeated blocker needs-input alert (target "default"): loading state detected: loading indicator [aria-busy="true"] on /work
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

