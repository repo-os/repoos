---
id: "1359"
title: "Release email: no mid-word headline cuts, no merge/WIP highlights, no duplicate notes"
type: bug
status: done
priority: p2
area: core
merged_commit: e61b89103ef310ee7a013c95c6822c13b340e751
assigned_to: ai
created_by: t@t
branch: feat/release-email-no-mid-word-headline-cuts-
created_at: "2026-12-12T03:09:28Z"
updated_at: "2026-12-12T12:51:39Z"
last_close_out_gate_ms: 1095196
last_close_out_gate_at: "2026-12-12T12:26:14.075Z"
review_passes: 8
review_rounds: 2
routing_switches: 1
routing_escalations: 1
dev_error_count: 2
---
## Problem
The v0.5.101 and v0.5.102 release emails are broken (confirmed by re-rendering with `repoos release email --preview <version>`).
- Highlights headlines and the subject are hard-cut at 64 characters mid-word with no ellipsis, e.g. "Server stability: a slow git command no longer shuts down the Re". The TL;DR repeats the truncated headline before the full sentence.
- v0.5.102 (auto-generated notes): all five Highlights, the subject and the TL;DR are merge commits or a WIP checkpoint ("Merge branch 'repoos/integrate/1356'", "WIP: engineer self-check checkpoint (#1356)"). Real fixes such as "fix(1352): needs-input alerts carry blocking questions" never reach Highlights.
- The full notes list the same "WIP: engineer self-check checkpoint (#N)" line many times.

## Desired UX
Highlights, TL;DR and subject read like a short human summary of what changed, each point stated once, nothing cut mid-word.

## Acceptance criteria
- [ ] Headlines are complete short phrases: authored in the notes, or cut at a word boundary with an ellipsis. Never a mid-word cut, in Highlights, subject or TL;DR.
- [ ] The subject uses the top headline only if it fits whole; otherwise a shorter authored or derived subject.
- [ ] The TL;DR states each point once (no truncated-then-full duplication).
- [ ] Merge commits and WIP/checkpoint commits are excluded from Highlights, TL;DR and subject; real fix/feat commits rank first. A release with no user-facing changes says so in one line.
- [ ] Identical lines in the full release notes are deduplicated.
- [ ] Regression tests use the v0.5.101 and v0.5.102 notes as fixtures: no headline, subject or TL;DR line ends mid-word; no headline is a strict prefix of its note unless it ends at a word boundary with an ellipsis; v0.5.102 Highlights come from its fix/feat commits; each checkpoint line appears at most once. The tests fail on the old code.
- [ ] Re-rendering v0.5.101 and v0.5.102 with `repoos release email --preview` shows complete headlines and subject.

## Notes for AI
Start in src/server/release-email.ts and the release-notes generation it reads. The emails already sent cannot be changed; do not send anything. Reported by Nick's Muse agent; v0.5.102 notes were auto-generated because the release was cut without curated notes.

## Activity

- 2026-12-12T03:09:28Z · created · t@t
- 2026-12-12T03:09:36Z · status inbox→ready
- 2026-12-12T03:09:37Z · status ready→active, branch
- 2026-12-12T03:30:46Z · status active→review
- 2026-12-12T03:30:46Z · message_queued at 2026-12-12T03:30:46.721Z
- 2026-12-12T03:30:46Z · note: shots: skipped — the diff (6 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-12T03:32:06Z · note: review pass 1: needs some work
- 2026-12-12T03:32:06Z · status review→active
- 2026-12-12T03:32:08Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-12T03:32:36Z · message_delivered: 1 message(s)
- 2026-12-12T03:40:43Z · body
- 2026-12-12T03:42:17Z · status active→review
- 2026-12-12T03:42:17Z · message_queued at 2026-12-12T03:42:17.529Z
- 2026-12-12T03:42:17Z · note: shots: skipped — visible change, no screenshots — the diff (8 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T03:43:56Z · note: review pass 2: needs some work
- 2026-12-12T03:43:56Z · message_delivered: 1 message(s)
- 2026-12-12T03:43:56Z · status review→active
- 2026-12-12T03:55:14Z · body
- 2026-12-12T03:56:51Z · status active→review
- 2026-12-12T03:56:51Z · message_queued at 2026-12-12T03:56:51.840Z
- 2026-12-12T03:56:51Z · note: shots: skipped — visible change, no screenshots — the diff (10 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T03:58:03Z · note: review pass 3: needs some work
- 2026-12-12T03:58:03Z · needs_input
- 2026-12-12T03:58:32Z · status review→active
- 2026-12-12T03:58:45Z · note: handoff requested (ui-review)
- 2026-12-12T04:16:36Z · message_queued at 2026-12-12T04:16:36.721Z
- 2026-12-12T04:16:36Z · handoff failed · ui-review handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1359.md
- 2026-12-12T04:16:36Z · message_delivered: 2 message(s)
- 2026-12-12T04:26:55Z · body
- 2026-12-12T04:28:27Z · status active→review
- 2026-12-12T04:28:30Z · note: shots: skipped — visible change, no screenshots — the diff (11 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T04:30:46Z · message_queued at 2026-12-12T04:30:46.118Z
- 2026-12-12T04:30:54Z · note: review pass 4: needs some work
- 2026-12-12T04:30:55Z · needs_input
- 2026-12-12T04:30:55Z · needs_input
- 2026-12-12T04:38:00Z · status review→active
- 2026-12-12T04:38:33Z · note: handoff requested (ui-review)
- 2026-12-12T04:50:35Z · orphaned run process stopped · pid 24586 · /opt/homebrew/bin/copilot --version · cpu 1s · age 7s
- 2026-12-12T04:50:36Z · orphaned run process stopped · pid 24589 · /Users/nick/.local/bin/cursor-agent --disable-sigusr1 --use-system-ca /Users/nick/.local/share/curso · cpu 1s · age 7s
- 2026-12-12T05:01:05Z · message_queued at 2026-12-12T05:01:05.436Z
- 2026-12-12T05:01:05Z · handoff failed · ui-review handoff failed at check · repoos check failed: tests — tests/handoff.test.ts > trusted server-side handoff > auto-formats the worktree before the commit gate, so the fix is committed (#0651) — at <anonymous> tests/handoff.test.ts:281:30 — Error: Test timed out in 15000ms.
- 2026-12-12T05:01:07Z · message_delivered: 2 message(s)
- 2026-12-12T05:24:15Z · note: handoff requested (cli)
- 2026-12-12T05:27:22Z · body
- 2026-12-12T05:30:01Z · status active→review
- 2026-12-12T05:30:14Z · note: shots: skipped — visible change, no screenshots — the diff (13 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T05:30:52Z · message_queued at 2026-12-12T05:30:52.939Z
- 2026-12-12T05:38:30Z · handoff failed · task-file handoff failed at check · reused check inputs changed during handoff — run the check again
- 2026-12-12T05:38:32Z · note: review pass 5: needs some work
- 2026-12-12T05:38:32Z · needs_input
- 2026-12-12T05:38:33Z · needs_input
- 2026-12-12T06:24:27Z · needs_input (review-rounds-exhausted) cleared for review again by human
- 2026-12-12T06:25:47Z · note: review pass 6: needs some work
- 2026-12-12T06:25:48Z · needs_input
- 2026-12-12T06:26:24Z · status review→active
- 2026-12-12T06:27:02Z · note: handoff requested (ui-review)
- 2026-12-12T06:46:40Z · status active→review
- 2026-12-12T06:46:41Z · message_overdue: still queued after 60m without being delivered
- 2026-12-12T06:46:41Z · message_queued at 2026-12-12T06:46:41.276Z
- 2026-12-12T06:46:41Z · note: shots: skipped — visible change, no screenshots — the diff (16 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T06:48:06Z · note: review pass 7: needs some work
- 2026-12-12T06:48:07Z · needs_input
- 2026-12-12T06:48:07Z · needs_input
- 2026-12-12T07:38:34Z · status review→active
- 2026-12-12T07:39:46Z · note: handoff requested (ui-review)
- 2026-12-12T07:57:25Z · message_queued at 2026-12-12T07:57:25.453Z
- 2026-12-12T07:57:25Z · handoff failed · ui-review handoff failed at check · repoos check failed: tests — tests/sign-in-users-qa-browser.test.ts > sign-in, users and user menu QA (#1239) > users list at 375px > shows a plain-English error, not an empty list, when Telegram links or the audit log cannot load — at tests/sign-in-users-qa-browser.test.ts:512:18 — TimeoutError: goto: Timeout 15000ms exceeded.
- 2026-12-12T07:57:27Z · message_delivered: 3 message(s)
- 2026-12-12T09:25:36Z · note: handoff requested (ui-review)
- 2026-12-12T09:51:06Z · message_queued at 2026-12-12T09:51:06.140Z
- 2026-12-12T09:51:06Z · handoff failed · ui-review handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1359.md
- 2026-12-12T09:51:08Z · message_delivered: 1 message(s)
- 2026-12-12T10:22:30Z · note: handoff requested (ui-review)
- 2026-12-12T10:24:24Z · body
- 2026-12-12T10:25:35Z · message_queued at 2026-12-12T10:25:35.063Z
- 2026-12-12T10:25:35Z · handoff failed · ui-review handoff failed at check · repoos check failed: ui-smoke — UI smoke test failed: Timed out after 30000ms waiting for a visible fixture card .task-card[data-task-id="9001"] after the board fetch settles (waitForFunction: Timeout 30000ms exceeded.)
- 2026-12-12T10:57:08Z · note: handoff requested (ui-review)
- 2026-12-12T11:01:22Z · body
- 2026-12-12T11:04:31Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-12T11:04:31Z · message_queued at 2026-12-12T11:04:31.158Z
- 2026-12-12T11:04:31Z · ↻ resuming engineer to read queued message
- 2026-12-12T11:27:08Z · handoff failed · ui-review handoff failed at check · server-side finalization timed out (deadline exceeded)
- 2026-12-12T11:27:27Z · note: handoff requested (ui-review)
- 2026-12-12T11:28:00Z · message_delivered: 2 message(s)
- 2026-12-12T11:30:22Z · status active→review
- 2026-12-12T11:30:24Z · note: shots: skipped — visible change, no screenshots — the diff (18 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-12T11:50:19Z · message_queued at 2026-12-12T11:50:19.869Z
- 2026-12-12T11:50:20Z · handoff failed · ui-review handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1359.md
- 2026-12-12T11:50:21Z · note: review pass 8: good to go
- 2026-12-12T11:50:21Z · needs_input
- 2026-12-12T11:59:53Z · watchdog: check wait escalated · waiting: waiting for a Playwright slot — position 2 (1 ahead); wait exceeds the handoff deadline for 30m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-12-12T12:06:12Z · close-out gate completed in 513s
- 2026-12-12T12:26:14Z · close-out gate completed in 1095s
- 2026-12-12T12:26:37Z · status done→done, release:success
- 2026-12-12T12:51:39Z · message_dropped: 1 queued message(s) discarded — task is done
