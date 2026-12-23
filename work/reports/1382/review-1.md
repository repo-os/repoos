---
task: "1382"
pass: 1
at: "2026-12-23T02:48:07.475Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/repeated-identical-close-out-failure-mus
state: ok
tree_identity: "a06b32926:"
---
## Verdict
`needs some work` — The repair handback overwrites the new needs_input flag, and the first identical gate failure never sets it.

## Relevance
`still relevant` — the #1379 deterministic gate loop and repeated-blocker loop remain possible.

## Evidence
None — server-only diff; `shots: skipped` is expected.

## Bugs
- **Class: lifecycle/teardown ordering** — `integration-orchestrator.ts:1713-1717` sets `needsInput` in `failOrReconcile`, then `onRecorded?.()` (1731) fires `onCloseOutGateFailure` → `scheduleCloseOutRepairHandback` (`close-out-repair.ts:70-79`), whose 3 s timer patches `status: active, needsInput: false` (clearing reason/detail) and resumes the engineer. On every `gateHandback` close-out (`integration-orchestrator.ts:2030-2038`) the flag is wiped ~3 s later and the retry loop continues; the other caller `handoff.ts:1767` has the same uncapped handback.
- **Class: stale failure identity** — `integration-orchestrator.ts:1703` reads `job.previousFailure`, but the in-run retry `beginRetryAttempt` (1998) only writes the coordinator record; `job` stays the pre-retry object. A first close-out where the gate fails twice identically has `previous=""`, so needs_input is never set; the condition only fires against a prior failed job's reason (≥4 gate runs).
- **Class: episode scoping in activity scanning** — `repeatedEngineerBlocker` (`task-watchdog.ts:201-211`) takes the last two matches across the whole body, unlike `alreadySurfaced`/`lastActivityTime` which stop at the latest `status →active`, so reports can pair across episodes. It also requires byte-identical assistant text plus one of five keywords; #1379's consecutive last-assistant messages differ and contain none, so it never fires.
- **Class: escalation path coverage** — detection lives only in `TaskWatchdog.handleStuck`, which requires `isStuck()` (5 min staleness). The CTO idle nudge (`cto-monitor.ts:247-355`) has its own 5 min timer and never checks `repeatedEngineerBlocker`, so it can nudge first and reset activity before the watchdog runs.
- **Class: close-out bookkeeping write path** — `integration-orchestrator.ts:1710-1718` uses only `this.getTask?.()` (no `findTaskFileById` fallback, unlike 4852/4916) and writes outside `withMainCheckout`; an index miss during reload skips silently, and an uncommitted write can race the pending `restoreReviewState` `git checkout HEAD -- <task-file>`.
- **Class: acceptance-criteria test coverage** — tests only exercise `repeatedGateFailureSignature` (with a synthetic reason, not the real `Results:…\nFull check output:` form) and `repeatedEngineerBlocker`; nothing checks needs_input is retained, that handback doesn't clear it, or that watch reports either case.

No further findings of this class were found after grepping: `close-out-repair.ts`, `close-out-task-status.ts`, `task-watchdog.ts` sibling activity scanners, `cto-monitor.ts`/`cto.ts` nudge paths, `integration-orchestrator.ts` sibling task-file writers, `commands/watch.ts` `driverItems`/`driver-brief.ts` `actionableNeedsInput`, and `notifications/reasons.ts`/`ui-app/src/lib/needs-input-ui.ts` reason registrations.

## Edge cases
- New `needsInputReason` values are absent from `AGENT_FAILURE_NEEDS_INPUT_REASONS` and the UI label/suggestion maps, so UI and notifications fall back to generic copy.
- `repeatedGateFailureSignature` does not strip the environment-failure suffix, so two env failures starting `check failed:` could flag needs_input while the refresh-install retry is intended.
- The recorded last-assistant text is truncated to 240 chars (`agents.ts:10191`), so long reports sharing a prefix match as identical.

## Suggestions
Register the two new reasons in the notification/UI reason maps and add integration tests through `failOrReconcile`, the watchdog, and `driverItems`.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

