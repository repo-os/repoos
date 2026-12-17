---
last_close_out_gate_ms: 1394092
last_close_out_gate_at: "2026-12-17T16:10:23.340Z"
id: "0662"
title: Authorized serve path
type: feature
status: review
needs_input: true
needs_input_reason: review-rounds-exhausted
needs_input_detail: "`needs some work` — Default-instance isolation is still unenforced, and expiry replay proof remains self-simulated."
human_step_decision: agent
human_step_decision_key: 4919576a
human_step_override: Cleared needs-human-step flag (sticky until acceptance criteria change)
human_step_override_key: 4919576a
priority: p1
area: server
story: Cloud attachment storage
depends_on: ["0660", "0661"]
assigned_to: ai
created_by: ""
branch: feat/authorized-serve-path
cli_override: codex
model_override: gpt-6.1-terra
created_at: "2026-10-05T08:29:09Z"
updated_at: "2026-12-17T16:10:23Z"
review_passes: 9
last_check_failure: "repoos check at 2026-12-12T22:06:07.278Z: repoos check failed: reused check inputs changed during handoff — run the check again"
review_rounds: 2
routing_switches: 1
review_failed_report_retries: 0
handoff_signal_retry_count: 2
engineer_stall_resume_log: "[{\"at\":\"2026-12-12T16:07:55.056Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-12-12T16:13:55.143Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-12-12T16:19:55.147Z\",\"reason\":\"clean-exit-without-handoff\"}]"
dev_error_count: 3
---
Slice 5: Private bucket, live authz check per request, short-lived download URLs, cross-repo/cross-instance isolation. Negative tests must fail if checks removed.

## Original prompt
Slice 5 of the Cloud attachment storage story (after 0658 interface, 0659 settings, 0660 Neon provider, 0661 stable reference format). Authorized serve path: private bucket, live authz check per request, short-lived download URLs, cross-repo/cross-instance isolation. Negative tests must fail if checks removed.

## Problem
Attachments stored in a private cloud bucket must not be retrievable by anyone who knows the object key. The server must check the requesting user's live RepoOS authorization on every download request, issue only short-lived URLs (not durable read credentials), and enforce isolation per repository and per RepoOS instance. Without this, possession of a reference or URL equals authorization, which violates the story's access-control model. Cross-repo and cross-instance leakage must be impossible even if a user has valid session tokens.

## Desired UX
No visible change for users who never configure cloud storage; local attachments continue to work identically. When cloud is active, a user clicks an attachment in a task or input and receives the file only if their live authorization passes; unauthorized or cross-repo attempts are rejected silently or with a clear denial, never with bytes or a working URL. The authorization check is per-request, not cached across requests, and the URL expires quickly enough that replay past expiry fails.

## Acceptance criteria
- Every download request performs a live authz check against the user's current RepoOS role/permissions before any bytes or URL are returned.
- Download URLs are short-lived; replay after expiry must fail (tested, not just configured).
- Bucket/objects are private; no durable read credentials are embedded or cached in RepoOS.
- Cross-repository access is rejected by a test that fails if the isolation check is removed.
- Cross-instance access is rejected by a test that fails if the instance-isolation check is removed.
- Negative tests exist for all three: missing authz check, missing cross-repo isolation, missing cross-instance isolation.
- No new runtime dependency unless explicitly authorized in this task; prefer server-side signing or presigned URL from the provider.
- Depends on 0660 (provider + credentials) and 0661 (reference format + resolver) being resolved first.

## Notes for AI
This is Slice 5 of the Cloud attachment storage story. Do not implement without 0660 and 0661 complete. The reference format from 0661 must be used; do not invent a new key format. The authz model should reuse the existing RepoOS authorization logic (session/user role) rather than introducing a parallel permission system. Keep the zero-runtime-dependency constraint in mind: prefer a server-mediated presigned URL or a provider-native short-lived URL mechanism over pulling in an AWS SDK. All isolation checks must have paired negative tests; do not rely solely on positive success tests. If a section does not apply, say so explicitly rather than leaving placeholders.

## Activity

- 2026-10-05T08:29:09Z · created · unknown
- 2026-10-05T11:15:28Z · needs_input
- 2026-10-05T12:05:18Z · needs_input
- 2026-10-05T12:06:49Z · body
- 2026-10-06T23:48:10Z · needs_input
- 2026-10-22T07:47:32Z · needs_input
- 2026-12-12T15:49:22Z · status inbox→ready
- 2026-12-12T15:49:24Z · status ready→active, branch
- 2026-12-12T15:50:31Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #0662 remains **active and incomplete**. I did not change any files or request handoff. Both prerequisite tasks are marked done. The existing Neon provider uses server-side signed reads, but its object namespace does not yet independe… · stderr: Reading additional input from stdin...
- 2026-12-12T15:56:47Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The work is still incomplete, so I have not requested handoff. I added a live user lookup to session authorization: role changes and user removal now affect subsequent authenticated requests. The focused auth-store test passed: **35 tests … · stderr: Reading additional input from stdin...
- 2026-12-12T16:02:52Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #0662 is still incomplete, so I have not emitted the handoff signal or run the scoped check. The worktree now contains a live user and role lookup for authenticated sessions, plus `private, no-store` headers on task, story, and input … · stderr: Reading additional input from stdin...
- 2026-12-12T16:07:55Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 1/3
- 2026-12-12T16:08:53Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #0662 remains active and is **not ready for handoff**. The existing changes make session authorization use the user’s current role and add `private, no-store` headers to attachment responses. The two affected auth test files passed: 4… · stderr: Reading additional input from stdin...
- 2026-12-12T16:13:55Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 2/3
- 2026-12-12T16:14:49Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The task is **not ready for handoff**. The existing changes refresh a session’s role and membership on each request, and the two focused auth test files pass: 40 tests total. The remaining security requirements are not implemented or verif… · stderr: Reading additional input from stdin...
- 2026-12-12T16:19:55Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 3/3
- 2026-12-12T16:20:39Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #0662 remains active and is **not ready for handoff**. The existing changes recheck the user’s current role for each session authorization and add no-store headers to attachment responses. The targeted auth tests passed: 40 tests acro… · stderr: Reading additional input from stdin...
- 2026-12-12T16:25:40Z · watchdog: escalated to needs_input · 3 automatic resume(s) in this active episode produced no handoff
- 2026-12-12T16:26:03Z · needs_input
- 2026-12-12T16:43:01Z · body
- 2026-12-12T16:44:49Z · status active→review
- 2026-12-12T16:44:49Z · message_queued at 2026-12-12T16:44:49.437Z
- 2026-12-12T16:44:49Z · note: shots: skipped — visible change, no screenshots — the diff (10 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T16:45:29Z · note: review pass 1: needs some work
- 2026-12-12T16:45:29Z · message_delivered: 1 message(s)
- 2026-12-12T16:45:29Z · status review→active
- 2026-12-12T16:49:16Z · cli_override, model_override
- 2026-12-12T16:49:51Z · agent exited with an error (cursor) · Cursor hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: RetriableError: [resource_exhausted] Error)
- 2026-12-12T17:20:56Z · cli_override, model_override
- 2026-12-12T17:20:56Z · needs_input
- 2026-12-12T17:36:28Z · body
- 2026-12-12T17:37:15Z · status active→review
- 2026-12-12T17:37:16Z · note: shots: skipped — visible change, no screenshots — the diff (11 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T17:37:16Z · message_queued at 2026-12-12T17:37:16.640Z
- 2026-12-12T17:37:16Z · status review→active
- 2026-12-12T17:37:19Z · CTO nudge: held — handoff gate is running
- 2026-12-12T17:37:58Z · message_queued at 2026-12-12T17:37:58.449Z
- 2026-12-12T17:40:30Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T17:41:04Z · watchdog: restarting engineer because a queued message waited 4m with no live process
- 2026-12-12T17:41:06Z · message_delivered: 2 message(s)
- 2026-12-12T18:03:28Z · body
- 2026-12-12T18:04:40Z · status active→review
- 2026-12-12T18:04:41Z · note: shots: skipped — visible change, no screenshots — the diff (20 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T18:05:30Z · message_queued at 2026-12-12T18:05:30.663Z
- 2026-12-12T18:05:31Z · note: review pass 2: failed — no usable report
- 2026-12-12T18:05:33Z · message_delivered: 1 message(s)
- 2026-12-12T18:05:40Z · note: review pass 3: failed — no usable report
- 2026-12-12T18:05:50Z · note: review pass 4: failed — no usable report
- 2026-12-12T18:05:50Z · needs_input
- 2026-12-12T18:28:57Z · needs_input (review-failed) cleared for review again by human
- 2026-12-12T18:29:39Z · note: review pass 5: needs some work
- 2026-12-12T18:29:40Z · status review→active
- 2026-12-12T18:36:23Z · note: handoff requested (ui-review)
- 2026-12-12T18:41:15Z · CTO nudge: held — handoff gate is running
- 2026-12-12T19:06:23Z · message_queued at 2026-12-12T19:06:23.320Z
- 2026-12-12T19:06:23Z · handoff failed · ui-review handoff failed at check · server-side finalization timed out (deadline exceeded)
- 2026-12-12T19:06:23Z · message_delivered: 1 message(s)
- 2026-12-12T19:11:15Z · CTO nudge: held — remote validation is running
- 2026-12-12T19:26:28Z · body
- 2026-12-12T19:33:43Z · cli_override, model_override
- 2026-12-12T19:33:58Z · message_queued at 2026-12-12T19:33:58.012Z
- 2026-12-12T19:36:15Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T19:47:51Z · body
- 2026-12-12T19:48:59Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-12T19:48:59Z · message_queued at 2026-12-12T19:48:59.793Z
- 2026-12-12T19:49:00Z · ↻ resuming engineer to read queued message
- 2026-12-12T19:49:00Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The full `repoos check` passed on retry, and I requested handoff for #0662 again. RepoOS reports finalization will run on exit; stopping here. · stderr: (empty)
- 2026-12-12T19:54:11Z · watchdog: restarted engineer after identical check failure · branch tip unchanged since the last failing handoff validation
- 2026-12-12T19:54:11Z · message_queued at 2026-12-12T19:54:11.819Z
- 2026-12-12T19:54:26Z · message_delivered: 2 message(s)
- 2026-12-12T19:58:23Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #0662 remains **active and incomplete**. I did not request handoff because the newest review’s findings remain unresolved: - The resilient attachment provider does not expose `temporaryUrl`, so the serving routes never reach the new s… · stderr: (empty)
- 2026-12-12T20:06:03Z · message_delivered: 1 message(s)
- 2026-12-12T20:06:23Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The recorded failure is a **10-minute finalization deadline**, but the timeout message does not identify which step caused it. The current branch tip is unchanged, and the newest review’s cloud isolation, privacy, and expiry findings remai… · stderr: (empty)
- 2026-12-12T20:16:18Z · CTO action: restart-stalled-agent (resume) · agent crashed or was interrupted mid-turn — ui-review handoff failed at check · server-side finalization timed out (deadline exceeded)
- 2026-12-12T20:20:00Z · agent exited with an error (codex) · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 8:34 AM.)
- 2026-12-12T20:20:14Z · cli_override, model_override
- 2026-12-12T20:20:15Z · needs_input
- 2026-12-12T20:51:18Z · agent exited with an error (copilot) · Copilot cannot reach its service. Check this computer's network connection, then retry. (CLI: error: Execution failed: Failed to get response from the AI model; retried 5 times (total retry wait time: 23.00 seconds) Last error: error sending request for url (https://api.individual.githubcopilot.com/responses): client error (Connect): operation timed out [ETIMEDOUT])
- 2026-12-12T21:19:04Z · needs_input
- 2026-12-12T21:19:25Z · cli_override
- 2026-12-12T22:03:46Z · body
- 2026-12-12T22:05:11Z · status active→review
- 2026-12-12T22:05:12Z · note: shots: skipped — visible change, no screenshots — the diff (25 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T22:06:04Z · message_queued at 2026-12-12T22:06:04.246Z
- 2026-12-12T22:06:05Z · note: review pass 6: needs some work
- 2026-12-12T22:06:05Z · needs_input
- 2026-12-12T22:33:12Z · message_delivered: 1 message(s)
- 2026-12-12T22:55:52Z · body
- 2026-12-12T22:56:50Z · message_queued at 2026-12-12T22:56:50.632Z
- 2026-12-13T00:21:30Z · message_overdue: still queued after 60m without being delivered
- 2026-12-15T13:49:20Z · model_override
- 2026-12-15T14:11:39Z · status review→active
- 2026-12-15T14:16:50Z · needs_input
- 2026-12-15T14:23:20Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-15T14:37:51Z · watchdog: auto-surfaced stuck task · status active→review · agent crashed or was interrupted mid-turn — ui-review handoff failed at check · server-side finalization timed out (deadline exceeded) · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-15T14:37:51Z · note: handoff requested (cli)
- 2026-12-15T14:42:37Z · CTO nudge: held — handoff gate is running
- 2026-12-15T14:46:17Z · message_delivered: 1 message(s)
- 2026-12-15T14:51:41Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The fixes are **not yet implemented**. An earlier #0662 handoff is still running its check against the worktree. I requested cancellation through `repoos review cancel`, but RepoOS still reports the handoff as running, so the worktree is n… · stderr: (empty)
- 2026-12-15T14:51:43Z · status active→review
- 2026-12-15T14:51:58Z · note: shots: skipped — visible change, no screenshots — the diff (26 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-15T14:52:07Z · needs_input
- 2026-12-15T14:54:01Z · needs_input (review-rounds-exhausted) cleared for review again by human
- 2026-12-15T15:03:14Z · message_queued at 2026-12-15T15:03:14.363Z
- 2026-12-15T15:03:17Z · handoff failed · task-file handoff failed at check · repoos check failed: · 20 step(s) · declared in repoos.toml (v1) · profile "default" · changed-path mode vs 5d3276275
- 2026-12-15T15:05:01Z · note: review pass 7: needs some work
- 2026-12-15T15:05:04Z · needs_input
- 2026-12-15T16:04:07Z · message_overdue: still queued after 60m without being delivered
- 2026-12-15T16:45:14Z · needs_input (review-rounds-exhausted) cleared for review again by human
- 2026-12-15T16:45:29Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 1h 59m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-15T16:47:33Z · note: review pass 8: needs some work
- 2026-12-16T01:30:50Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-16T10:14:09Z · message_overdue: still queued after 60m without being delivered
- 2026-12-16T11:32:21Z · status review→active
- 2026-12-16T11:32:23Z · watchdog: restarting engineer because a queued message waited 1229m with no live process
- 2026-12-16T11:32:24Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-16T11:32:28Z · message_delivered: 1 message(s)
- 2026-12-16T11:32:30Z · note: handoff requested (ui-review)
- 2026-12-16T11:33:38Z · CTO nudge: held — handoff gate is running
- 2026-12-16T11:35:02Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The task is **not ready for handoff**. I fixed temporary URL forwarding through the resilient provider and made the authorization gate respect fallback to local storage. Focused tests passed: 2 files, 10 tests. The review findings on insta… · stderr: Reading additional input from stdin...
- 2026-12-16T11:35:03Z · status active→review
- 2026-12-16T11:35:05Z · note: shots: skipped — visible change, no screenshots — the diff (30 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-16T11:52:36Z · message_queued at 2026-12-16T11:52:36.335Z
- 2026-12-16T11:52:36Z · handoff failed · ui-review handoff failed at check · repoos check failed: staleness — src/core/storage/neon.test.ts(237,33): error TS2345: Argument of type '{ prefix: string; }' is not assignable to parameter of type 'Pick<NeonStorageCredentials, "prefix" | "repositoryId">'.
- 2026-12-16T11:52:37Z · note: review pass 9: needs some work
- 2026-12-16T11:52:38Z · needs_input
- 2026-12-16T12:02:44Z · status review→active
- 2026-12-16T12:02:45Z · note: handoff requested (ui-review)
- 2026-12-16T12:26:15Z · status active→review
- 2026-12-16T12:26:16Z · message_queued at 2026-12-16T12:26:16.133Z
- 2026-12-16T12:26:16Z · note: shots: skipped — visible change, no screenshots — the diff (31 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-16T12:32:10Z · note: review pass 10: good to go
- 2026-12-16T12:32:10Z · needs_input
- 2026-12-16T12:37:52Z · note: review pass 11: needs some work
- 2026-12-16T12:37:52Z · needs_input
- 2026-12-16T12:42:32Z · status review→active
- 2026-12-16T12:42:33Z · note: handoff requested (ui-review)
- 2026-12-16T12:53:32Z · message_overdue: still queued after 60m without being delivered
- 2026-12-16T13:02:09Z · message_queued at 2026-12-16T13:02:09.954Z
- 2026-12-16T13:02:11Z · handoff failed · ui-review handoff failed at review · Engineering report narrative is 0 words; the hard limit is 1,200 words of narrative. Shorten it and request handoff again.
- 2026-12-16T13:02:12Z · message_delivered: 3 message(s)
- 2026-12-16T13:02:32Z · note: handoff requested (ui-review)
- 2026-12-16T13:04:26Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The TypeScript error from the first queued message is fixed on the current branch. The latest handoff failure remains: the engineering report draft is empty. A subsequent handoff check is still reported as running after I requested cancell… · stderr: Reading additional input from stdin...
- 2026-12-16T13:04:27Z · status active→review
- 2026-12-16T13:04:28Z · note: shots: skipped — visible change, no screenshots — the diff (33 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-16T13:21:24Z · note: review pass 12: needs some work
- 2026-12-16T13:21:25Z · needs_input
- 2026-12-16T13:21:25Z · needs_input
- 2026-12-16T13:21:28Z · message_queued at 2026-12-16T13:21:28.015Z
- 2026-12-16T13:21:28Z · handoff failed · ui-review handoff failed at validate · unexpected error: could not determine the dirty state of the checkout: git status exceeded its time budget
- 2026-12-16T14:35:36Z · message_overdue: still queued after 60m without being delivered
- 2026-12-17T04:41:16Z · message_overdue: still queued after 60m without being delivered
- 2026-12-17T15:44:00Z · close-out gate completed in 960s
- 2026-12-17T16:10:23Z · close-out gate completed in 1394s

