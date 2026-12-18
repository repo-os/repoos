---
id: "0648"
title: Pin cheap models on the certify flow to keep probe costs low
type: feature
status: done
priority: p2
area: core
merged_commit: cc6046af0b6d4fcc58d14db71f680be499dd557f
assigned_to: ai
created_by: ""
branch: feat/pin-cheap-models-on-the-certify-flow-to-
cli_override: opencode
model_override: opencode-go/deepseek-v4.1-flash
review_cli_override: cursor
review_model_override: composer-2.5
created_at: "2026-10-04T11:37:21Z"
updated_at: "2026-12-18T14:26:48Z"
last_close_out_gate_ms: 1233224
last_close_out_gate_at: "2026-12-18T14:20:06.997Z"
review_passes: 1
dev_error_count: 3
---
## Problem
`repoos certify <cli>` (src/commands/certify.ts → runAdapterContract in src/core/agent-contract.ts) makes 2–3 live model calls per harness (one-shot, resume, cancellation) with the prompt 'Reply with the single word OK.'. Only `pi` receives a model flag today (templates.modelArgs); the other nine harnesses (antigravity, claude code, codex, crush, cursor, github copilot, kiro, opencode, qwen code) run on whatever their configured default is — possibly a flagship model. Certifying all ten can cost real money for no benefit.

## Desired UX
- Each harness has a pinned cheap default model for the certify/probe flow, used unless `--model <id>` is passed. Print the model actually used in the probe output and in the manifest's verificationSource.
- Add `modelArgs` to each harness's CONTRACT_TEMPLATES entry (reuse the shapes in modelArgs() in src/server/agents.ts, incl. github copilot Auto efficiency tier and pi's provider/model split). Where a CLI has no model flag (e.g. kiro, crush?) say so and document how its default is chosen.
- Suggested starting picks (verify availability per CLI): claude code → Haiku 4.5; opencode → deepinfra/deepseek-ai/DeepSeek-V4-Flash-0731; pi → openrouter/deepseek/deepseek-v4.1-flash; github copilot → Auto efficiency; codex/antigravity/qwen code/cursor → smallest mini/flash tier; kiro/crush → harness default or small configured model.
- Keep the Debugger's own configured model separate: the Debugger default in agents.ts is a code default and can be overridden per user in the Agents page.

## Acceptance criteria
- certify and doctor --probe use the pinned cheap model by default for every harness that supports a model flag, with fixture tests proving the argument shapes (src/ui-app/tests/agent-contract.test.ts).
- --model still overrides.
- docs/agent-compatibility.md and user-docs/coding-harness-compatibility.md document the defaults and cost expectations.

## Notes for AI
Related: certify now skips already-certified versions unless --force.

## Activity

- 2026-10-04T11:37:21Z · created · unknown
- 2026-10-04T16:56:40Z · priority
- 2026-10-05T08:20:30Z · archived: Test archive
- 2026-12-17T12:59:22Z · cli_override, model_override
- 2026-12-18T06:49:56Z · unarchived
- 2026-12-18T06:50:00Z · status inbox→ready
- 2026-12-18T06:50:03Z · status ready→active, branch
- 2026-12-18T07:21:16Z · agent exited with an error (opencode) · OpenCode exited with an error. Open Raw CLI error for details. (CLI: network problem reaching the model provider, not a code issue: ConnectionRefused: Unable to connect. Is the computer able to access the url?)
- 2026-12-18T07:21:16Z · engineer crash recovery: resuming opencode + opencode-go/deepseek-v4.1-flash (1/3 crashes in 30m) · OpenCode exited with an error. Open Raw CLI error for details. (CLI: network problem reaching the model provider, not a code issue: ConnectionRefused: Unable to connect. Is the computer able to access the url?)
- 2026-12-18T07:21:21Z · needs_input
- 2026-12-18T07:22:46Z · agent exited with an error (opencode) · OpenCode exited with an error. Open Raw CLI error for details. (CLI: network problem reaching the model provider, not a code issue: ConnectionRefused: Unable to connect. Is the computer able to access the url?)
- 2026-12-18T07:22:46Z · engineer crash recovery: resuming opencode + opencode-go/deepseek-v4.1-flash (2/3 crashes in 30m) · OpenCode exited with an error. Open Raw CLI error for details. (CLI: network problem reaching the model provider, not a code issue: ConnectionRefused: Unable to connect. Is the computer able to access the url?)
- 2026-12-18T07:22:51Z · needs_input
- 2026-12-18T07:24:23Z · agent exited with an error (opencode) · OpenCode exited with an error. Open Raw CLI error for details. (CLI: network problem reaching the model provider, not a code issue: ConnectionRefused: Unable to connect. Is the computer able to access the url?)
- 2026-12-18T07:24:23Z · engineer crash recovery: surfaced instead of switching — a human-set task override (opencode + opencode-go/deepseek-v4.1-flash) is pinned, so RepoOS did not replace it (3/3 crashes in 30m)
- 2026-12-18T09:48:20Z · needs_input
- 2026-12-18T09:49:11Z · review_cli_override
- 2026-12-18T09:49:13Z · review_model_override
- 2026-12-18T10:01:04Z · message_queued at 2026-12-18T10:01:04.689Z
- 2026-12-18T10:01:05Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-18T10:06:04Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-18T10:06:15Z · queued message undelivered for 5m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-18T10:06:16Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: Remote validation is running on the tailnet runner; I'll block-wait on the background check to finish rather than ending the turn. · stderr: (empty)
- 2026-12-18T10:06:17Z · message_delivered: 1 message(s)
- 2026-12-18T10:11:04Z · message_queued at 2026-12-18T10:11:04.546Z
- 2026-12-18T10:11:05Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-18T10:14:06Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-18T10:14:10Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: Formatting is fixed; the previous check completed with only that format failure. Rerunning the scoped check now. · stderr: (empty)
- 2026-12-18T10:14:12Z · message_delivered: 1 message(s)
- 2026-12-18T10:16:04Z · message_queued at 2026-12-18T10:16:04.618Z
- 2026-12-18T10:16:05Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-18T10:20:20Z · queued message undelivered for 4m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-18T10:20:21Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: Formatting is fixed; the previous check completed with only that format failure. Rerunning the scoped check now. · stderr: (empty)
- 2026-12-18T10:20:23Z · message_delivered: 1 message(s)
- 2026-12-18T10:21:04Z · message_queued at 2026-12-18T10:21:04.864Z
- 2026-12-18T10:21:05Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-18T10:24:14Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-18T10:24:15Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: Formatting is fixed; the previous check completed with only that format failure. Rerunning the scoped check now. · stderr: (empty)
- 2026-12-18T10:24:16Z · message_delivered: 1 message(s)
- 2026-12-18T10:26:04Z · message_queued at 2026-12-18T10:26:04.739Z
- 2026-12-18T10:26:05Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-18T10:29:16Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-18T10:29:17Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: The scoped check is queued behind another local fallback job; while it waits I'll write the required engineering report draft. · stderr: (empty)
- 2026-12-18T10:29:18Z · message_delivered: 1 message(s)
- 2026-12-18T10:31:04Z · message_queued at 2026-12-18T10:31:04.821Z
- 2026-12-18T10:31:05Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-18T10:34:10Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-18T10:34:10Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: The scoped check is queued behind another local fallback job; while it waits I'll write the required engineering report draft. · stderr: (empty)
- 2026-12-18T10:34:11Z · message_delivered: 1 message(s)
- 2026-12-18T10:36:04Z · message_queued at 2026-12-18T10:36:04.729Z
- 2026-12-18T10:36:05Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-18T10:37:51Z · body
- 2026-12-18T10:39:14Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-18T10:39:15Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code 130) · last assistant: The scoped check is queued behind another local fallback job; while it waits I'll write the required engineering report draft. · stderr: (empty)
- 2026-12-18T10:39:15Z · message_delivered: 1 message(s)
- 2026-12-18T10:41:04Z · message_queued at 2026-12-18T10:41:04.738Z
- 2026-12-18T10:41:05Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-18T10:42:46Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-18T10:46:04Z · CTO nudge: held — handoff gate is running
- 2026-12-18T10:50:04Z · status active→review
- 2026-12-18T10:50:05Z · message_queued at 2026-12-18T10:50:05.071Z
- 2026-12-18T10:50:05Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-18T10:51:07Z · note: review pass 1: good to go
- 2026-12-18T11:51:27Z · message_overdue: still queued after 60m without being delivered
- 2026-12-18T13:15:42Z · watchdog: check wait escalated · waiting: waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 1h 43m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-18T14:19:29Z · watchdog: check wait ended or recovered — cleared needs_input
- 2026-12-18T14:20:06Z · close-out gate completed in 1233s
- 2026-12-18T14:21:47Z · status done→done, release:success
- 2026-12-18T14:26:48Z · message_dropped: 1 queued message(s) discarded — task is done
