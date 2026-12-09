## TL;DR

Handoff no longer silently treats a visible UI change as "no UI change to capture". When a task's title or acceptance criteria describe user-visible UI and no configured capture target matches, the plan now reports `visible change, no screenshots`, the reviewer prompt treats that as an evidence gap that cannot support `good to go`, and non-web projects can declare command-based capture targets (`[[shot.targets]]`) with globs. Screenshots produced during a scoped check land under the ignored task attachments directory so the worktree-drift guard stays clean. Review pass 1 caught an over-broad classifier; that was fixed in a second engineering round, and the task merged as `cc1bc7a`.

## Outcome

The shipped behaviour, in plain English:

- **Missing screenshots are named as a gap.** A diff that touches visible UI files but matches no capture target is reported as "visible change, no screenshots" rather than "the diff touches no capture target — no UI change to capture". A conservative classifier reads task title/body language plus common native UI file extensions (the reproduction case was a Kotlin/Swift-style native app), so native screens with no web preview are still recognised as UI.
- **The reviewer must ask for evidence.** The reviewer prompt describes the `missing` verification mode and says a visible change with no screenshots or a recorded manual check cannot get `good to go`; it has to request evidence instead. This stays advisory-only, consistent with AGENTS.md.
- **Non-web capture targets are configurable.** `[[shot.targets]]` in `repoos.toml` takes a project-supplied command plus path globs; the command writes images into `REPOOS_SHOT_DIR` and matching images are collected. The configuration schema surfaces "Capture targets" in Settings and links to the TOML editor for the repeatable table. The user documentation describes the fields and the output contract.
- **Check-time screenshots don't trip drift.** Command-capture output goes to `work/.attachments/<task>/shots`, which is Git-ignored, and the tracked-source snapshot excludes ignored paths. A regression test writes a screenshot there and asserts the snapshot is unchanged.
- **Regression coverage** was added for a native-only diff classification, the visible-change plan reason, the reviewer missing-evidence instruction, and the ignored-artifact snapshot.

Much of the branch's implementation already existed when the engineer resumed; the first round mainly corrected a stale assertion and added coverage rather than building the feature from scratch. Final verdict from review pass 2: **`good to go`** — pass-1's `plan-skip reason conflation` was fixed, and the acceptance criteria were judged covered in code, tests and docs.

## Process stats

- **Wall clock, created → done:** 2026-12-09T05:45:48Z → 2026-12-09T12:36:06Z = **6h 50m 18s**. The task was created with `needs_input` and body edits, then moved `inbox → ready → active` at 08:34.
- **Engineering rounds:** 2. Round 1 handed off at 2026-12-09T09:46:56Z; Round 2 handed off at 2026-12-09T11:27:39Z.
- **Review passes:** 2. Pass 1 at 2026-12-09T09:48:07Z (`needs some work`); pass 2 at 2026-12-09T11:28:54Z (`good to go`).
- **Engineer:** one session, `codex` / `gpt-6-luna`, started 2026-12-09T08:34:29Z, elapsed 7587s, **95,125,066 tokens**. One watchdog restart occurred during that span (see below).
- **Reviewer:** `cursor` / `composer-2.5`, two sessions of 65s and 67s. Tokens and cost: not recorded.
- **Routing:** two sessions, `Model router (jev)`, model unknown, 0s each.
- **Cost:** not recorded for any role.
- **Close-out gate:** completed in 1611s at 2026-12-09T12:34:42Z; task moved to done at 12:36:06Z.

## What went wrong

- **Two engineer turns ended without a handoff** (2026-12-09T08:55:06Z and 09:00:08Z). Both were deliberate turn ends so a queued message that had sat undelivered for 3m could be delivered; the harness reported the exit code as unknown. Codex stderr showed tooling noise: an `apply_patch` verification failure (`Failed to find expected lines in .../src/server/ui-handoff-gate.ts`) and repeated `Custom tool call output is missing for call id` errors. The queued messages were delivered after each turn end.
- **Handoff failed once**, at 2026-12-09T09:18:14Z: remote validation failed on the ThinkPad runner with `tests/shot-command.test.ts > handoff capture plans a command target (#0761) > skips with an actionable reason when the diff matches no capture target`. The test still asserted the old "touches no capture target" wording while the code returned the new "visible change, no screenshots" reason. Round 1 fixed the assertion to check both the visible-change wording and the actionable next step; the failure reproduced reliably in isolation, so it was a real stale expectation, not a flake.
- **Watchdog restart:** at 2026-12-09T09:21:23Z the watchdog restarted the engineer because a queued message had waited 3m with no live process. The message was delivered at 09:21:28Z and work resumed.
- **Review pass 1 found a real design bug** — `taskUiVerificationMode` in `src/server/ui-handoff-gate.ts` mapped *any* `planAutoCapture` `{ reason }` outcome to `missing` for a visible task. That included the reason emitted when engineer-made shots already exist ("N shot(s) already captured — an engineer-made capture pre-empts…"), so the reviewer prompt could forbid `good to go` for missing screenshots while the task drawer had shots. This was exactly the main success path the task targets. Round 2 narrowed `missing` to the explicit `visible change, no screenshots` outcome and added a stubbed regression test for both reason forms; pass 2 confirmed the fix.
- **Slow remote validation.** The scoped check ran the changed-path suite on a remote runner and took a long time; CTO nudges at 09:01:57Z and 11:12:09Z were held because the handoff gate was running. RepoOS's memory-pressure guard also briefly held one candidate runner before the run proceeded on the ThinkPad runner. Neither needed intervention beyond waiting.
- **Bookkeeping noise.** Review noted a landing WARN on this task's own file (close-out bookkeeping only), and handoff notes recorded `shots: skipped — Docs site skipped: no docs shot declared` on both passes. Neither blocked the merge.
- **Reviewer-suggested polish not landed:** documenting `missing` in the `UiVerificationMode` JSDoc above `ui-handoff-gate.ts` was suggested in both passes but is not recorded as done.

## Learnings

- **A capture-plan `reason` is not synonymous with missing evidence.** Reasons cover both genuine gaps and deliberate stand-downs because evidence already exists. Reviewer-mode selection should key on the one specific outcome that represents the gap, not on the presence of any reason. This is the durable lesson behind the pass-1 bug; it belongs in the `taskUiVerificationMode` code comment / `UiVerificationMode` JSDoc (`src/server/ui-handoff-gate.ts`) so the next editor of that boundary sees it, as the reviewer suggested.
- **Native-only diffs are their own regression class.** No web preview route exists, yet file extensions can still identify visible UI. Tests must include a native-only diff and must keep "no matching target" distinct from "no UI change" all the way through planning and reviewer prompting.
- **Generated evidence needs an explicitly ignored home.** Verification artifacts belong under `work/.attachments/` (Git-ignored, scaffolded by `repoos init`), so the drift guard measures source changes rather than screenshots. The new snapshot test pins this contract.
- **Wording is the contract.** The stale test failed purely because user-facing text changed; the plan reason prefix is now load-bearing for classification. Treat these reason strings as API and change them with their consumers.
- **The classifier is deliberately conservative.** `isLikelyVisibleUiChange` can miss plain `.java` Android paths when task text carries no UI keywords (flagged in pass 1 / pass 2 edge cases). That trade-off should stay documented in the user-facing shot-capture docs and the handoff docs updated in this change (`user-docs/review-and-close-out.md`).

## Follow-ups

None recorded. "Linked tasks" is empty, and no follow-up task was filed for the reviewer's JSDoc suggestion or for widening `isLikelyVisibleUiChange` beyond its conservative heuristic.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
