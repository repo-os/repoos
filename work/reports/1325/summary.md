## TL;DR

A failed close-out on an otherwise landable task no longer looks like a dead end. The card and drawer now offer **Retry Move to done** beside **Fix**, explain which one changes the branch and which one re-runs the gate, say **Close-out failed** instead of blaming the handoff, and warn when main has moved since the failure was recorded. The yellow gate-duration pill moved below the action row so **Move to done** stays next to **Stop work**. The server now stores main's tip at failure time so the "main changed" hint is only shown when it is true. Landed as `95046930`; close-out gate passed in 1454s.

## Outcome

The branch fixes the four confusions reported from #1312. `DoneErrorCard` gained optional `canRetry` and `mainChangedSinceFailure` props: **Retry Move to done** emits `retry` and reuses the existing `completeTask` / `moveToDone` path, while **Fix** keeps the repair handoff (dispatch an engineer to change the branch). Card eligibility mirrors review-ready landability; the drawer uses cached landable results plus the same busy guards as the header button. Explanatory lines use the existing muted hint style and sit before the buttons.

In `TaskDrawer` the "Last successful close-out gate" notice left `.quickbar-row` for `.close-out-gate-hint` on the following line, so it can no longer displace the primary action at phone or desktop width. Status selection already preferred close-out failures over generic handoff errors; the headline chip now reads **Close-out failed** when there is no live handoff error.

On the server, `CloseOutOrchestrator` captures main's commit at failure into `failureMainSha`. `getIntegrationJobs` compares that value with the current default-branch tip and sets `mainChangedSinceFailure` on failed jobs only, and only runs git when at least one failed job carries a stored tip. `updateJob` clears both `failedAt` and `failureMainSha` when a job leaves the failed phase. Records written before this change, or where `rev-parse` failed at failure time, produce no hint rather than a guess.

Tests added or extended: `done-error-card.test.ts`, `task-card-review-verdict.test.ts`, `task-drawer-status-summary.test.ts`, `task-drawer-landable.test.ts` (drawer retry click → `completeTask`, gate-pill placement, main-changed hint), `close-out-reason.test.ts` (orchestrator SHA capture and API readback) and `integration-job.test.ts` (persistence and clearing). Preview fixtures `card:closeOutFailedLandable` and `drawer:closeOutFailedLandableNarrow` seed task 9999 for the declared shots, including a 375px drawer width. A stray 194-line `.repoos-check-1325.log` was removed and `.gitignore` gained a rule covering it.

Final verdict: review pass 4 — `good to go`, qualified `STALE-EVIDENCE-ONLY` (handoff captures predated the final tree and the declared 375px shot had no matching capture entry). Close-out gate completed in 1454s, release succeeded, status `done`. One acceptance criterion was read as intent rather than literal text: the badge says "Close-out failed" for every close-out stage rather than naming the specific failing step.

## Process stats

- 4 engineering rounds; 4 review passes (good to go → needs some work → needs some work → good to go).
- Start to done: created 2026-12-09T16:52:45Z, done 2026-12-09T23:04:43Z — 6h 11m 58s wall clock. Close-out gate itself: 1454s.
- Engineers: `codex` / `gpt-6.1-terra` (rounds 1–2), then `cursor` / `composer-2.5` (rounds 3–4). Recorded sessions: gpt-6.1-terra, 6838s, 52,336,186 tokens, cost not recorded, status errored; composer-2.5, 8483s, 52,337,186 tokens, cost not recorded, finished. Engineer launch 16:53:17Z; the run was swapped via `cli_override` / `model_override` at 21:09:14Z.
- Reviewers: pass 1 `composer-2.5` (75s; tokens and cost not recorded); passes 2–4 `haiku` (`claude code`) at 144s / 27,874 tokens / $0.044058440000000004, 109s / 17,803 tokens / $0.029585400000000005, and 127s / 23,433 tokens / $0.05612340000000001. Reviewer agent/model was overridden at 18:30:36–37Z; the first pass therefore ran on a different model from the rest.
- 11 `debugger` sessions on `opencode-go/deepseek-v4.1-flash` between 19:42:32Z and 21:10:35Z, each 3–8s, tokens and cost not recorded. One routing session (`Model router (jev)`, model unknown, 0s).
- Totals for all sessions are not recorded: engineer cost is absent, the composer-2.5 review pass has no usage, and the debugger sessions have none.

## What went wrong

**First handoff failed on remote validation (17:44:22Z).** Three suites failed: `tests/ui-verification-config.test.ts` (stale-only review refresh, #0766/#0772), `tests/work-board-large-perf-browser.test.ts` (1200-task board, WebKit, 375px budget) and `tests/agent-review.test.ts` (follow-up freeze, Land anyway on mini). The failure queued a message; the watchdog restarted the engineer at 17:47:31Z after the message waited 3m with no live process. The recovery turn re-ran the changed-path check without touching the implementation and validation passed — 442 test files, 6,607 tests (one skipped), plus the isolated timing pass, browser smoke and rendered contrast. The earlier failures did not reproduce, so their original cause remains unestablished and is recorded as such rather than explained away.

**Review pass 1 was `good to go`, then the task went back to `active` (18:32:12Z)** because the work still had to be committed and re-handoffed. The branch tip the reviewer approved was not the final one, which is why later passes saw stale captures.

**An engineer turn ended without a handoff (19:21:09Z).** The engineer had implemented the styling and captured both shots but would not request handoff: RepoOS had written the PNGs into the main checkout, which the run had been told was off-limits, and it asked for permission to read them.

**Review pass 2 (`needs some work`) demanded tests the spec implied but the branch lacked:** no coverage of drawer retry, gate-pill placement or the drawer hint, and no server test for `failureMainSha` capture/readback or `mainChangedSinceFailure`. It also flagged the stale shot tree (`6ae741e257` vs HEAD `be626d52d`) and asked that `getIntegrationJobs` not shell out to git on every poll. Both were fixed in round 3.

**Codex crashed repeatedly (19:42:32Z onward).** The first crash was `codex_core::session: failed to record rollout items: thread … not found`, followed by crash recovery resuming `codex` + `gpt-6.1-terra` (1/3 crashes in 30m). Every subsequent restart then died the same way with `Reading additional input from stdin...`, and the watchdog cycled the engineer roughly every 10 minutes from 19:52:56Z to 21:20:44Z — eleven restarts and eleven 3–8s debugger sessions — including one "engineer stopped by request" (20:54:32Z) and the `cli_override`/`model_override` swap to `cursor` / `composer-2.5` at 21:09:14Z.

**Queued messages could not be delivered to those dead turns.** Four times (21:35:31, 21:40:23, 21:46:38, 21:50:31Z) the harness ended the turn with exit code 143 purely to deliver a queued message; the last assistant text in each was about copying the `## Shots` section into the branch task file. An orphaned `ssh` validation process (pid 29857, 13m old) was stopped at 21:51:15Z.

**`repoos update --shots` from the linked worktree wrote the main checkout's task file,** not the branch copy, so the `## Shots` block had to be duplicated by hand into the branch task file for handoff capture. Combined with full local `repoos check` runs being repeatedly interrupted during Tailscale remote validation, this consumed most of the 19:25–22:12Z window.

**Review pass 3 (`needs some work`) found a committed check log:** `.repoos-check-1325.log`, 194 lines at the repo root, tracked but not ignored. Round 4 deleted it and added the ignore rule; pass 4 confirmed both.

**Pass 4 still carried stale evidence.** Captures were for tree `6ae741e257` while HEAD was `f7b2b376c`, the declared 375px drawer shot had no matching capture entry, and the visual result of round 2's `DoneErrorCard` markup/CSS changes (including deletion of the red `.done-error-fix` styling) was never seen. It was accepted as `STALE-EVIDENCE-ONLY`.

## Learnings

- **A failed close-out is a distinct state from a handoff failure and from a review failure,** even though the copy previously conflated all three. The failure record ("the last gate attempt failed") and merge readiness ("it can be attempted now") answer different questions and the UI must show both. Worth a line in `docs/agent-workflow-rules.md` or an ADR if the close-out/landability split grows more UI surface.
- **Staleness hints need a snapshot, not a heuristic.** Comparing the current tip with the validation base would have lied when main moved during the gate; storing `failureMainSha` at failure time is the honest basis, and omitting the hint for old or unknown records is the correct fallback. This belongs in `docs/close-out-pipeline.md` alongside the failure-record description.
- **Keep informational chrome out of the primary action row.** A wrapped pill silently steals the first row from the primary button on narrow widths — a general UI rule worth adding to `docs/agent-ui-and-preview-conventions.md`.
- **Ad-hoc check logs must not be written inside the repo.** Redirecting `repoos check` output to a named root file got it committed; the `.gitignore` rule is in place, but the habit is the durable lesson.
- **`repoos update --shots` resolves the task file against the main checkout even when run from a linked worktree,** so a runner must mirror the `## Shots` block into the branch task file. This is a real friction point and is not yet written down anywhere durable.
- **Stale captures quietly weaken review.** All three declared shots should be re-captured on the final tree; approving on evidence from an older tree produced the `STALE-EVIDENCE-ONLY` verdict that closed this task.

## Follow-ups

None recorded — no follow-up tasks were filed from this work.

Review suggestions that were left open and are not captured by any task: re-capture the three declared shots (including the 375px drawer row) on the final tree; confirm whether `Fix` should keep its removed red `.done-error-fix` styling; and decide whether the badge should name the specific close-out stage rather than the generic "Close-out failed". A related open behaviour — `repoos update --shots` writing the main checkout's task file from a linked worktree — also has no task yet.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
