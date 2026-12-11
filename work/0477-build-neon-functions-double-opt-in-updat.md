---
id: "0477"
title: Build Neon Functions double-opt-in updates service
type: feature
status: done
human_step_decision: human
human_step_decision_key: ff3c7440
human_step_override: Cleared needs-human-step flag (sticky until acceptance criteria change)
human_step_override_key: ff3c7440
priority: p2
area: infra
story: Email subscriber list
merged_commit: 62b9b304afd0ab3e3179816a104ff60450e31cb5
assigned_to: ai
created_by: ""
branch: feat/build-neon-functions-double-opt-in-updat
created_at: "2026-09-21T12:07:13Z"
updated_at: "2026-12-11T18:02:09Z"
last_close_out_gate_ms: 682719
last_close_out_gate_at: "2026-12-11T17:53:50.534Z"
review_passes: 2
review_rounds: 1
routing_switches: 1
handoff_signal_retry_count: 2
dev_error_count: 1
engineer_failover: "{\"cli\":\"opencode\",\"model\":\"opencode-go/deepseek-v4.1-flash\"}"
---
## Problem

RepoOS needs an owned, consent-based email-updates channel without putting database or Resend credentials in the static landing site.

## Desired UX

A public HTTP service accepts an email address, sends a one-time confirmation link, and only activates the subscriber after that link is used. Resend delivers confirmation mail and later broadcasts; Neon retains the authoritative subscription and consent lifecycle.

## Acceptance criteria

- [ ] Add a Neon Functions service declared in `neon.ts`, with TypeScript handlers for `POST /updates/subscribe`, `GET /updates/confirm`, and `POST /webhooks/resend`.
- [ ] Add versioned Neon Postgres migrations for subscribers, hashed expiring one-time confirmation tokens, and idempotent webhook-event receipts.
- [ ] Validate and normalize submitted emails; make repeated subscriptions safe; add basic bot/rate-limit protection appropriate to an unauthenticated public endpoint.
- [ ] `subscribe` records `pending`, sends a Resend transactional confirmation email, and never adds an unconfirmed address to the Resend Audience.
- [ ] `confirm` consumes the token exactly once, marks the subscriber active, and creates or updates its Resend Audience contact.
- [ ] Verify Resend webhook signatures and idempotently mirror unsubscribe, bounce, and complaint state into Neon.
- [ ] Store only secret references/configuration in deployment environments; document required variables (`DATABASE_URL`, Resend API key, audience ID, webhook signing secret, public confirmation origin). Do not commit credentials.
- [ ] Include hermetic unit/integration tests with mocked Resend requests and migrations/schema validation.
- [ ] Add an operator runbook explaining Neon project linking/deployment, Resend domain verification, required DNS records, audience creation, webhook registration, and rollback.

## Notes for AI

Neon Functions should own this HTTP boundary; keep `landing/` static. Use a module-level `pg` pool as recommended for Neon Functions. Resend broadcasts are operated from the Resend dashboard initially—do not build a campaign-authoring UI. Keep the service dependency footprint deliberate; this repository has a zero-runtime-dependencies constraint, so do not add packages to the core RepoOS app merely for this service.

## Dependencies

Run before the landing-page signup task. A human must provision the Neon project and Resend account/domain and add secrets before production deployment.

## Activity

- 2026-09-21T12:07:13Z · created · unknown
- 2026-09-21T20:11:12Z · story
- 2026-10-06T23:48:10Z · needs_input
- 2026-10-22T07:47:34Z · needs_input
- 2026-12-11T14:42:43Z · status inbox→ready
- 2026-12-11T14:42:45Z · status ready→active, branch
- 2026-12-11T14:46:09Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #0477 remains incomplete and active. I removed the preliminary implementation because its consent and provider-failure handling was not ready for review; the worktree is clean. The investigation confirmed that the landing page already… · stderr: Reading additional input from stdin... 2026-12-11T14:43:58.947603Z ERROR codex_core::tools::router: error=exec_command failed: CreateProcess { message: "Rejected(\"Failed to create unified exec process: No such file or directory (os error 2)\")" } 2026-12-11T14:45:56.629537Z ERROR codex_core::tools::router: error=exec…
- 2026-12-11T15:08:08Z · agent exited with an error (codex) · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 11:58 PM.)
- 2026-12-11T15:08:09Z · engineer crash recovery: switched codex + gpt-6.1-terra → opencode + opencode-go/deepseek-v4.1-flash after 1/3 crashes in 30m · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase m…
- 2026-12-11T15:08:16Z · needs_input
- 2026-12-11T15:59:58Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The service is implemented, but **handoff is blocked**: the required RepoOS check exited with status 1 after remote validation. Its output exceeded the display limit, so the failing step remains unidentified. Production provisioning and li… · stderr: (empty)
- 2026-12-11T16:43:52Z · note: adopted orphaned engineer pid 89046
- 2026-12-11T16:52:04Z · body
- 2026-12-11T16:53:51Z · CTO nudge: held — handoff gate is running
- 2026-12-11T17:11:33Z · status active→review
- 2026-12-11T17:11:33Z · message_queued at 2026-12-11T17:11:33.259Z
- 2026-12-11T17:11:33Z · note: shots: skipped — visible change, no screenshots — the diff (11 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-11T17:13:33Z · note: review pass 1: needs some work
- 2026-12-11T17:13:33Z · message_delivered: 1 message(s)
- 2026-12-11T17:13:33Z · status review→active
- 2026-12-11T17:39:47Z · body
- 2026-12-11T17:40:39Z · status active→review
- 2026-12-11T17:40:39Z · message_queued at 2026-12-11T17:40:39.419Z
- 2026-12-11T17:40:39Z · note: shots: skipped — visible change, no screenshots — the diff (13 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-11T17:42:09Z · note: review pass 2: good to go
- 2026-12-11T17:53:50Z · close-out gate completed in 683s
- 2026-12-11T17:53:57Z · status done→done, release:success
- 2026-12-11T18:02:09Z · message_dropped: 1 queued message(s) discarded — task is done
