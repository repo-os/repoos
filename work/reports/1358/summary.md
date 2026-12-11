## TL;DR

Task #1358 made the two remaining driver alerts self-explanatory: CTO escalations and repeated handoff failures now write their diagnostic text into the task's needs-input detail at the point the flag is raised, so `repoos watch --needs-driver` and the driver brief show *why* without a trip to the activity log. Two one-line production changes plus tests; one review pass, verdict "good to go"; landed 2026-12-11T21:12:57Z as commit `018f53407674bb16a11d76f15fa114e700553869`.

## Outcome

Before this task, a `cto-escalation` alert or an `identical-handoff-failures` alert showed only the machine reason. The human-readable explanation existed only in the activity log (`src/server/cto.ts`, `src/server/handoff-failure-loop.ts`), so a driver had to dig for it. The fix sets `needsInputDetail` where each flag is raised, leaving the machine reasons and activity entries unchanged. The existing brief and watch formatting already print `needsInputDetail`, so no alert format changed.

Shipped:

- `src/server/cto.ts` — +1 / −0: the escalation reason already passed into the CTO path is now also stored as the needs-input detail.
- `src/server/handoff-failure-loop.ts` — +1 / −0: the failure detail already passed to the watchdog parking path is now stored as the needs-input detail.
- `src/ui-app/tests/cto-monitor-skip.test.ts` — +22 / −1: writes an escalation to a temporary task, parses it back, and checks both the machine reason and the detail.
- `src/ui-app/tests/task-watchdog.test.ts` — +1 / −0: the existing repeated-failure parking test now also asserts the persisted failure detail.

The capture note recorded 6 changed paths, i.e. the four code/test files above plus bookkeeping. No UI changed, so shots were skipped correctly.

Final verdict: review pass 1, `state ok`, **"good to go"**, with the reviewer noting the landing checklist showed only the task-file conflict that close-out resolves. Release recorded `release:success`.

## Process stats

- **Dev rounds:** 1 engineering round (codex, `gpt-6.1-terra`), started 2026-12-11T20:47:02.999Z, elapsed 467s, 2,155,778 tokens, cost not recorded.
- **Review rounds:** 1 pass, 2026-12-11T20:56:23.212Z, `state ok`, verdict good to go, github copilot (model recorded as `default`), 50s, tokens and cost not recorded.
- **Routing:** two Model router (jev) sessions, model `unknown`, 0s each, at 20:46:59.861Z and 20:55:32.316Z; tokens and cost not recorded.
- **Restarts or swaps:** none recorded.
- **Wall-clock, created to done:** 2026-12-11T18:43:51Z → 2026-12-11T21:12:57Z = 2h 29m 6s. Most of that was waiting: the task sat in `needs_input` until it went `inbox→ready` at 20:46:57Z. From `ready→active` (20:46:59Z) to done (21:12:57Z) = 25m 58s.
- **Handoff to review:** `active→review` at 20:55:31Z; review pass recorded 52s later.
- **Close-out gate:** completed in 963s (16m 3s) at 21:12:40Z; status `done` 17s later.
- **Tokens:** 2,155,778 recorded in total (all from the engineer session). Cost: not recorded for any role.

## What went wrong

No crashes, stalls, failed handoffs, restarts, swaps or flaky checks are recorded. The run was short and clean.

Two things were noted but did not block:

- **Task-file conflict in the landing checklist.** Review pass 1 reported a conflict on the task file itself. Close-out resolved it as expected; this is the normal self-modifying bookkeeping case, not a code conflict.
- **Shots skipped.** The handoff note recorded shots as skipped because the 6 changed paths touch no capture target's globs. That is the intended behaviour for a non-UI diff, not a failure.

An implementation detail worth recording: both flag-raising sites keep their existing early return for tasks already flagged, so nothing is re-raised. That also means pre-existing flags are **not** backfilled — the reviewer flagged this explicitly as an edge case and a suggestion rather than a bug, since the task only asked for alerts raised from now on.

## Learnings

- **Write the diagnostic detail at the flag site.** The activity log already held the information; drivers read the structured needs-input detail, not the log. The general rule — when raising a needs-input flag, set its detail where the flag is raised — belongs with the driver-alert documentation in `docs/driver-notes.md` (and could be a one-line pointer in the AGENTS.md driver section), so the next alert path doesn't repeat the same gap.
- **Prefer extending existing plumbing over adding alert formats.** Because the brief and watch code already print `needsInputDetail`, the whole fix was two one-line writes plus tests. Checking what already consumes a field before inventing a new one kept the change to a negligible diff.
- **One focused assertion per path is enough.** The tests reuse the existing escalation and parking flows and add one detail check, rather than standing up new fixtures. Small tasks benefit from this shape.
- **Already-flagged tasks are a silent blind spot.** The early-return idempotence means any alert raised before a change like this keeps its old terse text forever. Worth remembering when altering alert payloads.

## Follow-ups

None filed. Review pass 1 suggested backfilling needs-input detail onto flags raised before this change if old escalations must also read clearly; that was left as a suggestion with no task created. It remains an idea, not scheduled work.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
