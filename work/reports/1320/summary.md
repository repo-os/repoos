## TL;DR

One engineering round and one review pass fixed a stale checks progress bar on board cards: when the handoff snapshot was marked stale (or a local check slot had aged out) and nothing was actually running, the card now hides the bar and timer, while a genuinely running check still takes precedence. Merged as `ec2763bf3a8376cf78e1273b72669b40d12958ad`; verdict `good to go`.

## Outcome

The board card was rendering its `ChecksProgressDisplay` whenever `activeTaskChecksBusy` considered a task busy, and that gate accepted either a running check, a handoff-in-flight signal, or any local check slot. A durable handoff progress snapshot left over after review passed — or an old local slot — therefore kept the whole block visible: progress bar, "Checks · step N of M" copy, and a growing elapsed timer. This is what #0201 and the RepoOS board's own #1317 showed, including the self-contradictory "stale" label decorating a live-looking bar.

The fix moves the decision into a single card-level visibility gate in `src/ui-app/src/components/TaskCard.vue`. The indicator is suppressed when the handoff is marked stale or a local check slot has passed `CHECK_WAIT_STALLED_MS`, unless a running task check or a fresh local slot confirms current work. That covers the case the task body flagged as distinct from a missing final-step event: #1317's snapshot was step 11 of 14, so staleness, not step count, is the evidence that matters. A check re-run after review passed still renders immediately. Progress source and copy are unchanged when the indicator legitimately shows.

Shipped change: `TaskCard.vue` +12/−1, plus a regression test in `src/ui-app/tests/task-card-handoff-actions.test.ts` (+51) that mounts the real card on a passed-but-stale handoff and asserts no check progress element, then mutates the store to a running check and asserts the indicator returns without remounting — exercising both first paint and the reactive path the SSE/poll handlers drive. The task's declared `/work` shot used the existing `card:handoffStaleActive` fixture.

Final verdict: review pass 1, `good to go`. Close-out gate completed in 1189s and the release published successfully.

## Process stats

- Engineering rounds: 1 (round 1, 2026-12-09T13:10:34.978Z).
- Review passes: 1 (pass 1, 2026-12-09T13:13:34.259Z, state `ok`, verdict `good to go`). No re-review, restart or model swap recorded.
- Wall clock, created to done: 2026-12-09T10:35:58Z → 2026-12-09T17:00:59Z, about 6h 25m.
- Engineer: `codex` agent, model `gpt-6-luna`, session started 2026-12-09T12:05:22.626Z, 2064s elapsed, 10,593,153 tokens, cost not recorded.
- Reviewer: `reviewer` agent, model `composer-2.5`, session started 2026-12-09T13:10:41.266Z, 173s elapsed, tokens not recorded, cost not recorded.
- Routing: `Model router (jev)`, model unknown, session started 2026-12-09T13:10:37.093Z, 0s elapsed, tokens and cost not recorded.
- Close-out gate: started from main and completed in 1189s at 2026-12-09T16:59:13Z.
- Note on timing: the engineer session began roughly 1.5h after creation, and close-out began some hours after the 13:13 review pass; the facts record no reason for either gap, so the causes are not recorded here.

## What went wrong

**UI verification failed on a fixture that did not render.** At 12:23:26Z the handoff gate reported `missing-target` for the declared shot: state `card:handoffStaleActive` did not render on target `default`, with the page at `/work?shotState=...` apparently not applying the fixture. A message was queued and delivered to the engineer within seconds. The engineer then reworked the shot configuration and the body notes (edited at 12:24:38Z and 12:43:26Z); verification later passed at 13:10:33Z with 1 of 1 shot captured and a clean console. Root cause of the fixture failure is not recorded beyond the gate's report.

**The declared shot did not highlight what it claimed.** The reviewer observed that the handoff PNG did show #1317 in Review with "Move to done" and no checks bar (consistent with the fix), but the highlighted task was #1320 itself, sitting PAUSED in Active — not the stale-handoff fixture task. The shot therefore evidenced the surrounding board rather than the specific card state, which is the same class of problem as the earlier fixture failure.

**First focused test attempt failed on fixture shape.** The new test initially used `null` output and an incomplete task-check object; another card computation assumes each output is a string, so the malformed data produced render errors. This was a test-fixture defect, not product behaviour; the corrected fixture passed all eight tests in the focused file.

**Two CTO nudges reported the handoff gate held.** At 12:17:14Z and 12:52:14Z the CTO nudged with "held — handoff gate is running". These were normal queued-gate waits, not stalls, and resolved when the gate finished.

**A queued message went overdue.** A message queued at 13:10:36Z (on the active→review transition) was still queued 60 minutes later and flagged `message_overdue` at 15:46:49Z. Whether it was ever delivered is not recorded.

**Reviewer edge cases left open.** The reviewer noted that the regression test used `state: "passed"` with `stale: true`, where the bar was likely already hidden via `handoffInFlight`, so it does not mount a stalled `localCheckSlot` — the busier #1317 path. It also noted the acceptance criterion about a leftover issue badge on review→done is untouched (the task notes scoped the work to checks progress only), and that after a `handoff:done` SSE event the durable `handoffStatuses` may lag until the 3s review poll clears `running`, a pre-existing, usually brief window.

## Learnings

- **A stale marker is not a fix; it is a reason to stop rendering.** Decorating a progress bar "stale" while still drawing the bar and its ticking timer produces exactly the contradictory card the task reported. Activity indicators should render only when something confirms current activity. This belongs as a rule in `docs/agent-ui-and-preview-conventions.md`.
- **Progress payloads and activity ownership have different lifetimes.** A terminal handoff snapshot may stay useful for logs or diagnostics long after the card should stop presenting it as live; the busy gate must weigh freshness, not merely presence.
- **New live evidence outranks old terminal metadata.** A check re-run after review passed must override the stale handoff record, which is why the guard is scoped to stale evidence rather than to "handoff finished".
- **Step count is the wrong signal.** #1317 stalled at step 11 of 14, so treating only the final step as terminal would have missed the common case.
- **Declared shots need their fixture verified, not just declared.** Both shot problems this task hit (fixture not applying, wrong task highlighted) argue for confirming the rendered `state` fixture and the highlight target before handoff; the guidance lives in `docs/agent-ui-and-preview-conventions.md`.
- **Component-level tests are the right level here.** The defect spanned store state, a derived visibility condition and template rendering; formatting-only tests would miss a stale slot holding the block open or a live update reopening it.

## Follow-ups

None filed. Linked tasks record none, and the reviewer's two suggestions — a regression using `state: "running"`, `stale: true` and a stalled `localCheckSlot` on a review card, and the untouched review→done issue-badge criterion — were left as review notes rather than new tasks.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
