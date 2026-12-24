---
task: "1382"
pass: 4
at: "2026-12-23T09:24:05.170Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/repeated-identical-close-out-failure-mus
state: ok
tree_identity: "79270e22c4:79270e22c4"
---
## Verdict
`needs some work` — Gate identity survives a green gate, and combined-reason env detection can drop real failures.

## Relevance
`still relevant` — #1381 fixed the specific secret-scan defect, but repeated gate failures and repeated engineer blockers still need human escalation.

## Evidence
The latest declared `Needs-input task card` shot (`default-1.png-1.png`, tree `79270e22c4`) is non-blank on `/work` and renders #9999's human-step card, but not either new reason label. `ui-verification/1382.json` still records both auto captures declared `/` vs landed `/work`; there is no usable visual proof of the new labels.

## Bugs
- **Class: stale failure identity** — `src/server/integration-orchestrator.ts:1667-1678`: `gateFailure` is written on a failed gate and never cleared when validation later passes. Sequence: close-out 1 fails gate A; close-out 2 passes validation then fails during publishing/timeout (leaving `gateFailure: A`); close-out 3 fails gate A once and compares equal to that stale value, flagging `needs_input` as “the same gate failed twice” although the gate passed in between. Clear `gateFailure` once validation succeeds.
- **Class: combined-reason classification** — `src/server/integration-orchestrator.ts:1667-1674`: `isCloseOutEnvironmentFailure(reason)` is tested against the synthesized reason. If attempt 1 was an environment failure and attempt 2 a real `check failed:`, the `NOTE: the first attempt failed differently (${firstReason})` suffix embeds attempt 1's env text, so the real failure's signature is dropped and escalation needs another close-out. Use the per-attempt `envFailure` value instead of reclassifying the combined string.

No further findings of this class were found after grepping: `gateFailure` writers/readers in `integration-job.ts` (`enqueue`, `updateJob`, `readJob`, `advanceAttempt`), `timeoutJob`/`failCrashed`/`failOrReconcile` callers, `close-out-requeue.ts`, `close-out-repair.ts`, `task-watchdog.ts` sibling scanners, `cto-monitor.ts`, reason maps, and watch/driver paths.

## Edge cases
- First close-out still hands back to the engineer; escalation starts only on the second failed close-out.
- `flagRepeatedGate` retries every 5s indefinitely on persistent write errors and never re-checks task status/job ownership, so a delayed retry could flag a task that has since moved on.
- Both new reasons are absent from `DIAGNOSABLE_REASONS`, so Debugger one-liners are not generated.

## Suggestions
Add a regression test for a gate failure followed by a passing validation that fails at publish/timeout, and re-capture a needs-input card using one of the new reasons on the final tree.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-23T09:21:01.310Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

