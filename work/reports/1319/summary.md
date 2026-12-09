## TL;DR

Main was red because #1318 moved the phone pipeline bar to `right: 82px` and three tests still pinned the old `right: 12px` geometry. This task changed only the two stale test files, confirmed with real WebKit geometry that the new bar stays inside the viewport at 320px and 390px and clears the floating controls, and shipped with one engineering round, one `good to go` review pass, and a successful release. No component styles or other UI were touched. The root cause of the miss — source-reading tests are invisible to Vitest's `--changed` module graph — was diagnosed but deliberately not fixed here.

## Outcome

Delivered a test-only fix for the three failures blocking every close-out:

- `src/ui-app/tests/mobile-touch-affordances.test.ts` — the source pin changed from `right: 12px` to `82px`, matching #1318's intentional phone offset that keeps the active pipeline chip clear of the fixed Work add control.
- `src/ui-app/tests/page-height-browser.test.ts` — the 320px and 390px cases no longer assert that the pipeline bar must overlap the floating-heads container. They now assert the bar's right edge is no farther right than the heads' left edge, while the pre-existing checks still require the bar's left edge to be non-negative and its right edge to sit inside the viewport.

The browser fixture built from the shared and component scoped CSS measured the pipeline right edge at 220px on a 320px viewport and 290px on a 390px viewport, against heads starting at 262px and 332px. So the bar was never clipped: it ended 42px before the control stack at both widths. The failing assertion encoded the old overlap relationship, not a real layout defect, so the tests were corrected and no layout was changed.

All 114 assertions in the two focused files passed. Main's suite is unblocked and the branch landed as `d8b6d05462d7bff1f32598265281ad2b098fbc3f`.

**Final verdict:** review pass 1 `good to go`, close-out gate completed, release `success`.

## Process stats

| Metric | Value |
| --- | --- |
| Engineering rounds | 1 (round 1, 2026-12-09T10:49:13.380Z) |
| Review passes | 1 (pass 1, 2026-12-09T10:50:29.292Z, `good to go`) |
| Created → done | 2026-12-09T10:08:03Z → 2026-12-09T11:50:09Z (6126s, 1h 42m 6s) |
| Created → review request | 2026-12-09T10:08:03Z → 2026-12-09T10:49:16Z (2493s, 41m 33s) |
| Close-out gate | 1153s |
| Engineer | codex · gpt-6-luna · started 2026-12-09T10:08:21.336Z · 2179s · 3,500,513 tokens · cost not recorded · finished |
| Reviewer | cursor · composer-2.5 · started 2026-12-09T10:49:33.536Z · 56s · tokens not recorded · cost not recorded · finished |
| Model routing | Model router (jev) · model unknown · 0s · tokens/cost not recorded · finished |

No engineer restarts, no model swaps, no reviewer replacement. Exactly one engineer session and one review pass are recorded. Aggregate token and cost totals for the task beyond the engineer's token count are not recorded.

## What went wrong

**Main went red on #1318's scoped-check blind spot.** #1318's scoped gate never ran the tests that pin the old pipeline-bar layout, so a green scoped check landed a change that failed the full suite, and every close-out candidate after it failed. This task did not introduce that failure; it existed on main and had already failed #1312 three times. The engineer reproduced all three failures from the task worktree before editing, confirming the diagnosis. Resolution: update the two stale expectations to match the shipped design.

**Why the scoped check missed them.** Investigation of `scripts/select-test-files.mjs` and the `repoos check` integration showed the scoped selector relies on Vitest's `--changed <merge-base>` module-graph selection plus a short always-run safety list. `mobile-touch-affordances.test.ts` reads `IntegrationStatusBar.vue` via `readFileSync`, and the browser test assembles CSS and source strings dynamically. Neither creates a static module edge, so a component-only change does not select them. The fix was intentionally scoped out of this P0 to avoid widening the change.

**Validation queue stall, not an implementation failure.** The required changed-path check's three remote validation attempts were all skipped because their measured link throughput did not meet the runner's configured floor. RepoOS fell back to a local check queued at position 2 behind one already-active check, which is why the handoff gate held. A CTO nudge at 10:47:03Z recorded the state as "held — handoff gate is running". No code change was needed; the check completed and handoff followed at 10:49:16Z.

**Close-out bookkeeping warning only.** The reviewer noted a task-file merge WARN during close-out; main's copy of the task file wins, so it is bookkeeping and did not block landing.

No crashes, no failed handoffs, no flaky test results, no engineer restarts, and no re-review rounds occurred on this task.

## Learnings

**Source-reading tests must be in an always-run set.** Any test that inspects another file with `readFileSync`, or assembles CSS/source strings dynamically, has no module-graph edge and will not be selected by Vitest's `--changed`. This is the durable lesson from this task and it belongs in repo docs — either alongside the check documentation (`user-docs/check.md`) or in `docs/debugging-check-failures.md` as an entry on "green scoped check, red main" — and, once a task authorizes it, as an explicit always-run entry or source-dependency mapping in `scripts/select-test-files.mjs`. It should not live only in this report.

**A scoped check is not evidence about main.** The gate here is documented as a fast self-check, not the merge gate, and this incident is a concrete demonstration: a component-only diff can pass changed-path selection while breaking pinned layout tests. Worth citing in the same docs section as the example.

**Pin the usable relationship, not the previous geometry.** The browser cases were defending "the bar overlaps the heads container", which was never the goal. Asserting viewport containment plus clearance from the controls (`pipelineRight ≤ headsLeft`, with the `82px` source pin providing the clearance contract) describes the intended UX and would have tolerated #1318's intentional change while still catching clipping. This generalizes to other geometry fixtures.

**Fixture fidelity matters.** The WebKit fixture omits the real `.mobile-add-task` button, so clearance from the add control is enforced indirectly by the `82px` source pin rather than measured against the control itself. Acceptable here, but a future fixture that includes the real control would make the assertion direct.

## Follow-ups

None recorded — the task's linked-tasks list is empty, so no new tasks were filed as a result of this work.

One recommendation remains unfiled: the reviewer and engineer both suggested always-running (or explicitly mapping) source-reading layout tests so a component-only change cannot skip them again. That is the item described under Learnings and would need a task before any change to `scripts/select-test-files.mjs`.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
