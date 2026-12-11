## TL;DR

Task 1345 fixed a bug in the allowlist group/project merge: an expired project pause (`paused = true`, `pausedUntil` in the past) could hide an active group pause for the same CLI, leaving a paused CLI selectable. The fix landed on 2026-12-11 as commit `22b07061737f745ab2ec861a4a24c64abe037c15`. It took one engineering round and one review pass; the verdict was **good to go**, and close-out released successfully.

## Outcome

The merge in `src/core/allowlist-groups.ts` now evaluates both the group row and the project row at one captured time, discards expired pause candidates, and keeps the latest still-active pause. A missing or invalid deadline is treated as indefinite, consistent with the existing fail-closed selection logic, and an indefinite pause beats a dated one. The selected pause is carried as a unit, so its reason stays aligned with its deadline. Equal deadlines keep the existing preference for the project entry, and rows present on only one side keep their existing behaviour.

The same selection applies to per-model pauses. Tests in `src/ui-app/tests/allowlist-groups.test.ts` cover the cases named in the task — project expired plus group active, group expired plus project active, and both active with different deadlines — plus both orders of differing active deadlines, indefinite pauses on either side, two expired pauses, and an invalid deadline, each exercising whole-CLI and model pauses. `docs/allowlist-groups.md` was updated (+3 / −2) to describe the actual precedence: a pause on either side stays a pause, and an expired pause never weakens an active one.

The reviewer confirmed the reported mask was still present on main before the change and that the merge now keeps the latest still-active pause. Final state: **done**, review verdict **good to go**, release **success**.

## Process stats

- **Engineering rounds:** 1. Engineer agent `codex`, model `gpt-6.1-terra`, started 2026-12-11T04:45:23.880Z, elapsed 1116s, **3,742,139 tokens**. Cost not recorded.
- **Review rounds:** 1 pass. Reviewer agent `cursor`, model `grok-4.7-low`, started 2026-12-11T05:04:48.711Z, elapsed 134s, state `ok`, verdict `good to go`. Tokens and cost not recorded.
- **Routing:** two `Model router (jev)` sessions, model recorded as `unknown`, 0s each — one at task start (2026-12-11T04:45:20.799Z) and one at review handoff (2026-12-11T05:04:43.739Z).
- **Restarts / swaps:** none recorded.
- **Wall-clock:** created 2026-12-11T03:38:16Z, done 2026-12-11T05:36:12Z — **1h 57m 56s** from creation to done. (The task became `active` at 04:45:20Z.)
- **Close-out gate:** completed in 1153s, ending in a successful release.

## What went wrong

Nothing crashed, stalled, or failed a gate. The task ran as a single engineering round and a single review pass, with no restarts, model swaps, failed handoffs, or flaky checks recorded.

Two lesser points are worth recording for future readers:

- **Screenshots were not captured.** The handoff note says shots were skipped because this was a visible change but the diff matched no capture target. The reviewer marked the pass `EVIDENCE-GAP-ONLY` and still accepted it: the diff changes no view, the task declared no `## Shots`, and the visible effect is limited to which pause Budget Controls and override selection show after a merge. This did not block anything, but it means the review carried no visual evidence.
- **A residual edge case was noted, not fixed.** Review pass 1 observed that `normalizeAllowlistRows` in `src/core/budget-allowlist.ts` still keeps the first `pausedUntil` when one file lists the same CLI twice (`prior?.pausedUntil ?? pause.pausedUntil`). That path is outside the group/project merge; an expired first deadline could still hide a later active one there. The reviewer classified it as a suggestion rather than a finding against this task, and it was left alone.

The task body was also edited at 2026-12-11T05:00:56Z while the engineering round was running; no impact was recorded.

## Learnings

- **Evaluate deadlines before combining pause flags.** Merging pause state field-by-field can turn a restrictive group policy into an effective unpause. Pause selection has to happen first, as a unit, so the flag, deadline, and reason stay consistent. This is now written into `docs/allowlist-groups.md`, which is the durable home for the precedence rule.
- **Indefinite and malformed deadlines need the same fail-closed interpretation everywhere.** The fix deliberately reused the existing pause-activity predicate so merging and selection cannot drift into different readings of what counts as expired.
- **Latest active deadline wins; equal deadlines keep the project preference.** That ordering is now documented and tested, so future changes to the merge have a stated contract to preserve rather than an implicit one.
- The engineer’s own summary put it well: the previous merge combined fields from different sources, so selecting the pause as a unit was necessary to keep its reason aligned with its deadline. That rationale belongs with the merge code or its documentation, not only in a transcript.

## Follow-ups

None filed. Linked tasks: none recorded.

Review pass 1’s observation about duplicate CLI rows in `normalizeAllowlistRows` remains unfiled; if that path matters, it should become a separate task against `src/core/budget-allowlist.ts` rather than being folded into this fix.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
