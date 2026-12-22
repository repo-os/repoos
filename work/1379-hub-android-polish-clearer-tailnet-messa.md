---
id: "1379"
title: "Hub Android polish: clearer tailnet messages and smoother first run"
type: feature
status: done
priority: p2
area: mobile
merged_commit: 39fff8b79532a476a942d3f401db0af49f32c6b1
assigned_to: ai
created_by: t@t
branch: feat/hub-android-polish-clearer-tailnet-messa
cli_override: claude code
model_override: sonnet
review_cli_override: codex
review_model_override: gpt-6.1-terra
created_at: "2026-12-21T12:43:58Z"
updated_at: "2026-12-22T17:34:45Z"
last_close_out_gate_ms: 822648
last_close_out_gate_at: "2026-12-22T17:09:48.650Z"
review_passes: 7
last_check_failure: "repoos check at 2026-12-22T16:30:29.761Z: repoos check failed: · 20 step(s) · declared in repoos.toml (v1) · profile \"default\" · changed-path mode vs 15af18e24"
close_out_repair_count: 2
review_rounds: 2
routing_switches: 1
routing_escalations: 1
---
Nick ran the latest Hub debug build on an Android emulator (Pixel 7, Android 16) and reviewed it. He also saw a confusing tailnet message on his phone.

## Problem
- Tailnet messages read like app faults and don't say what to do. Sources: `mobile/src/tailnet.ts` ("This server's Tailscale discovery isn't available…", "Couldn't reach that server…"), `TailnetDiscoveryView.vue` ("No RepoOS servers answered from this server's tailnet."). When a trusted server has no Tailscale, the app should explain it and offer a next step (add by URL), not look broken.
- First run: the Find servers button on Add server leads to a dead end ("Add one server you trust before finding others", `app-state.ts`).
- Add server: grey "dev" / "https://dev.repoos.org" placeholders look like real values; "Display name" doesn't say it's optional.
- A failed save shows "Can't reach that server" with no reason (no network, certificate, timeout) and no way to save a server that is temporarily offline.
- Empty first screen: lots of empty space, the only button at the bottom edge.
- Settings: the "renamed to RepoOS Hub in 2025" line is internal history; the Classic theme picker is a small plain dropdown.
- General polish: press feedback, haptics, screen transitions, 48dp tap targets.

## Plan
1. Tailnet wording first: say what happened, name the server, mute the note (not red), one clear next-step button.
2. Hide or disable Find servers until a server is saved, with a one-line reason.
3. Add server: neutral placeholders, mark Display name optional, specific failure reasons, a "Save anyway" option.
4. Empty state: put Add server and Find on tailnet together under the text.
5. Settings: remove the rename line; theme swatches instead of the dropdown.
6. Press feedback, haptics, transitions, tap-target sizes.
Keep all colour schemes and light/dark working. Update tests in `src/ui-app/tests/mobile-server-list.test.ts`. Do not build UI beyond what is listed.

## Acceptance criteria
- Each tailnet message states what happened and the next step; none shows as a red error unless the action actually failed.
- With no saved servers, Find servers is hidden or disabled with a reason.
- Add server placeholders are clearly examples; failed save gives a specific reason and a Save anyway option.
- Settings has no internal-history line; theme choice shows swatches.
- Checked on an emulator in light and dark; tests pass.

## Notes for AI
Mobile app lives in `mobile/` (Vite + Vue, Capacitor). Build with `just build-android`, install on an emulator, check light and dark. Tailnet code: `mobile/src/tailnet.ts`, `mobile/src/components/TailnetDiscoveryView.vue`, `mobile/src/app-state.ts`.

## Activity

- 2026-12-21T12:43:58Z · created · t@t
- 2026-12-21T12:43:59Z · needs_input
- 2026-12-21T12:44:03Z · body: Notes for AI (added)
- 2026-12-21T12:44:03Z · needs_input
- 2026-12-21T18:02:11Z · status inbox→ready
- 2026-12-21T18:02:16Z · status ready→active, branch
- 2026-12-21T18:07:55Z · body
- 2026-12-21T18:25:18Z · body
- 2026-12-21T18:32:07Z · body
- 2026-12-21T18:53:27Z · CTO nudge: held — handoff gate is running
- 2026-12-21T18:57:02Z · message_queued at 2026-12-21T18:57:02.632Z
- 2026-12-21T18:57:05Z · message_delivered: 1 message(s)
- 2026-12-21T19:08:27Z · message_queued at 2026-12-21T19:08:27.734Z
- 2026-12-21T19:08:28Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-21T19:11:33Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-21T19:11:35Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The full check has started remote validation and is still running. I’m letting it complete; if the smoke failure reproduces locally, I’ll use its diagnostics to make a durable fixture or readiness fix. · stderr: (empty)
- 2026-12-21T19:11:36Z · message_delivered: 1 message(s)
- 2026-12-21T19:13:27Z · message_queued at 2026-12-21T19:13:27.986Z
- 2026-12-21T19:13:28Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-21T19:16:34Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-21T19:16:34Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The isolated smoke rerun passed, including light/dark responsive checks. The failed handoff report is dated earlier than this rerun, so I’m rerunning the required scoped RepoOS check now to get fresh end to end verification before requesti… · stderr: 2026-12-21T19:11:46.056303Z ERROR codex_core::tools::router: error=write_stdin failed: Unknown process id 53865
- 2026-12-21T19:16:35Z · message_delivered: 1 message(s)
- 2026-12-21T19:18:27Z · CTO nudge: held — handoff gate is running
- 2026-12-21T19:21:02Z · status active→review
- 2026-12-21T19:21:03Z · message_queued at 2026-12-21T19:21:03.032Z
- 2026-12-21T19:21:03Z · note: shots: skipped — visible change, no screenshots — the diff (11 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-21T19:23:20Z · note: review pass 1: needs some work
- 2026-12-21T19:23:21Z · message_delivered: 1 message(s)
- 2026-12-21T19:23:22Z · status review→active
- 2026-12-21T19:45:11Z · body
- 2026-12-21T20:06:00Z · body
- 2026-12-21T20:06:00Z · body
- 2026-12-21T20:13:27Z · CTO nudge: held — handoff gate is running
- 2026-12-21T20:17:05Z · status active→review
- 2026-12-21T20:17:06Z · message_queued at 2026-12-21T20:17:06.110Z
- 2026-12-21T20:17:06Z · note: shots: skipped — visible change, no screenshots — the diff (17 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-21T20:19:13Z · note: review pass 2: needs some work
- 2026-12-21T20:19:14Z · message_delivered: 1 message(s)
- 2026-12-21T20:19:16Z · status review→active
- 2026-12-21T20:59:00Z · CTO nudge: held — handoff gate is running
- 2026-12-21T21:13:13Z · status active→review
- 2026-12-21T21:13:13Z · message_queued at 2026-12-21T21:13:13.858Z
- 2026-12-21T21:13:15Z · note: shots: skipped — visible change, no screenshots — the diff (21 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-21T21:15:41Z · note: review pass 3: needs some work
- 2026-12-21T21:15:41Z · needs_input
- 2026-12-21T22:21:03Z · message_overdue: still queued after 60m without being delivered
- 2026-12-22T07:24:44Z · cli_override, model_override
- 2026-12-22T07:24:58Z · cli_override
- 2026-12-22T07:26:17Z · cli_override
- 2026-12-22T07:26:22Z · model_override
- 2026-12-22T07:26:35Z · review_cli_override, review_model_override
- 2026-12-22T07:26:37Z · review_model_override
- 2026-12-22T07:26:41Z · status review→active
- 2026-12-22T07:26:52Z · message_delivered: 1 message(s)
- 2026-12-22T07:55:59Z · status active→review
- 2026-12-22T07:55:59Z · message_queued at 2026-12-22T07:55:59.828Z
- 2026-12-22T07:56:00Z · note: shots: skipped — visible change, no screenshots — the diff (23 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-22T07:56:43Z · note: review pass 4: needs some work
- 2026-12-22T07:56:44Z · needs_input
- 2026-12-22T07:56:44Z · needs_input
- 2026-12-22T08:13:40Z · status review→active
- 2026-12-22T08:13:42Z · needs_input
- 2026-12-22T08:33:17Z · note: handoff requested (ui-review)
- 2026-12-22T08:37:19Z · status active→review
- 2026-12-22T08:37:20Z · message_queued at 2026-12-22T08:37:20.061Z
- 2026-12-22T08:37:20Z · note: shots: skipped — visible change, no screenshots — the diff (23 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-22T08:38:02Z · note: review pass 5: good to go
- 2026-12-22T11:01:09Z · status review→active
- 2026-12-22T11:01:09Z · note: close-out repair: gate-failure
- 2026-12-22T11:01:09Z · message_overdue: still queued after 60m without being delivered
- 2026-12-22T11:01:10Z · message_delivered: 2 message(s)
- 2026-12-22T11:12:13Z · body
- 2026-12-22T11:30:12Z · body
- 2026-12-22T11:35:32Z · message_queued at 2026-12-22T11:35:32.723Z
- 2026-12-22T11:36:19Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-22T11:38:33Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-22T11:38:39Z · message_delivered: 1 message(s)
- 2026-12-22T12:11:20Z · message_queued at 2026-12-22T12:11:20.597Z
- 2026-12-22T12:11:20Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T12:14:25Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-22T12:14:26Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 143) · last assistant: The scoped check is running again, and I'll hand off only if it comes back green. · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T12:14:27Z · message_delivered: 1 message(s)
- 2026-12-22T12:16:20Z · CTO nudge: held — handoff gate is running
- 2026-12-22T12:18:33Z · status active→review
- 2026-12-22T12:18:33Z · message_queued at 2026-12-22T12:18:33.798Z
- 2026-12-22T12:18:34Z · note: shots: skipped — visible change, no screenshots — the diff (25 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-22T12:19:14Z · note: review pass 6: good to go
- 2026-12-22T14:26:34Z · status review→active
- 2026-12-22T14:26:34Z · note: close-out repair: gate-failure
- 2026-12-22T14:26:35Z · message_overdue: still queued after 60m without being delivered
- 2026-12-22T14:26:35Z · message_delivered: 1 message(s)
- 2026-12-22T14:27:40Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The merge gate is failing on a bug in the secret scanner, not on anything in the task's code. I haven't fixed it, and the task isn't ready to hand off. **Cause.** I rebuilt the merge gate's candidate (main plus this branch) and ran the gua… · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T14:31:21Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T14:31:26Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: I'm blocked, and I'm not handing off. The merge-gate secret scan fails closed on this branch. The cause is a bug in `gitAddingCommitForPath` in `src/core/branch-artifact-guard.ts`. A file that was added and later deleted on the branch (`sr… · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T14:36:21Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T14:36:26Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Still blocked, so I'm not handing off. Nothing has changed since my last report. - **Blocker:** the merge gate's secret scan fails closed on `src/ui-app/tests/mobile-hub-add-server-stale.test.ts`. That file was added and later deleted on t… · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T14:41:21Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T14:41:25Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Still blocked, with nothing changed since my last two reports, so I'm not handing off. The merge-gate secret scan fails closed on this branch. A test file (`src/ui-app/tests/mobile-hub-add-server-stale.test.ts`) was added and later deleted… · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T14:46:21Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T14:46:25Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Still blocked, and nothing has changed since my last three reports. I'm not handing off, because the merge gate would fail again. **Blocker:** the secret scan fails closed on `src/ui-app/tests/mobile-hub-add-server-stale.test.ts`. That fil… · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T14:51:21Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T14:51:25Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Still blocked. Nothing has changed since my last four reports, and I'm not handing off, because the merge gate would fail again. **Blocker:** the secret scan fails closed on `src/ui-app/tests/mobile-hub-add-server-stale.test.ts`, a file ad… · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T14:56:21Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T14:56:25Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Still blocked, with nothing changed since my last five reports. I'm not handing off, because the merge gate would fail again. **Blocker:** the secret scan fails closed on `src/ui-app/tests/mobile-hub-add-server-stale.test.ts`, a file added… · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T15:01:21Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-22T15:01:26Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Still blocked, and nothing has changed since my last six reports. I'm not handing off, because the merge gate would fail again. **Blocker:** the secret scan fails closed on `src/ui-app/tests/mobile-hub-add-server-stale.test.ts`, a file add… · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T15:01:41Z · status active→review
- 2026-12-22T15:01:41Z · note: close-out failed — restored review status for retry (#0838)
- 2026-12-22T15:01:42Z · note: handoff requested (cli)
- 2026-12-22T15:06:21Z · CTO nudge: held — handoff gate is running
- 2026-12-22T15:22:36Z · message_queued at 2026-12-22T15:22:36.505Z
- 2026-12-22T15:22:36Z · handoff failed · task-file handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1379.md
- 2026-12-22T15:22:37Z · message_delivered: 1 message(s)
- 2026-12-22T15:22:50Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: I rewrote the missing engineering report draft at `.repoos/engineering-report-drafts/1379.md`, so that handoff failure is fixed. I'm still not requesting handoff, because the close-out gate would fail again. **Blocker:** the secret scan fa… · stderr: 2026-12-21T20:54:26.296709Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/.repoos/engineering-report-drafts/1379.md: The first scoped check in the prior round needed a fixture…
- 2026-12-22T15:38:28Z · note: handoff requested (ui-review)
- 2026-12-22T15:52:54Z · message_queued at 2026-12-22T15:52:54.283Z
- 2026-12-22T15:52:55Z · handoff failed · ui-review handoff failed at review · the previous engineering report's source commit (e4c97be4a0fc7a242038b683f741581c1e16e13b) is not an ancestor of this round's source, so a round-relative diff base cannot be determined (was the branch rebased or reset?). Restore the branch history that contains the reviewed round before requesting handoff.
- 2026-12-22T15:52:56Z · message_delivered: 1 message(s)
- 2026-12-22T16:06:21Z · CTO nudge: held — handoff gate is running
- 2026-12-22T16:30:23Z · message_queued at 2026-12-22T16:30:23.785Z
- 2026-12-22T16:30:27Z · message_delivered: 1 message(s)
- 2026-12-22T16:30:34Z · engineer stopped by request
- 2026-12-22T16:30:36Z · held, held-reason, held-at
- 2026-12-22T16:31:18Z · released
- 2026-12-22T16:31:19Z · note: handoff requested (ui-review)
- 2026-12-22T16:40:26Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 30m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-22T16:53:54Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-22T16:54:23Z · status active→review
- 2026-12-22T16:54:24Z · message_queued at 2026-12-22T16:54:24.475Z
- 2026-12-22T16:54:28Z · note: shots: skipped — visible change, no screenshots — the diff (28 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-22T16:55:12Z · note: review pass 7: good to go
- 2026-12-22T17:09:48Z · close-out gate completed in 823s
- 2026-12-22T17:12:23Z · status done→done, release:success
- 2026-12-22T17:34:45Z · message_dropped: 1 queued message(s) discarded — task is done
