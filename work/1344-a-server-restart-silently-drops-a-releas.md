---
id: "1344"
title: A server restart silently drops a release email that is waiting for GitHub to publish
type: bug
status: done
priority: p2
area: server
merged_commit: cc062d284c8d94097d83fd3bef2ed6b1febe82e5
assigned_to: ai
created_by: t@t
branch: feat/a-server-restart-silently-drops-a-releas
cli_override: codex
model_override: gpt-6.1-terra
created_at: "2026-12-11T02:52:33Z"
updated_at: "2026-12-11T04:45:23Z"
last_close_out_gate_ms: 1060908
last_close_out_gate_at: "2026-12-11T04:41:57.342Z"
review_passes: 1
---
## Problem
v0.5.101 was released at 2026-12-10T22:44:30Z and the server was restarted about a minute later. The release email never arrived: the wait for GitHub to publish assets runs only in memory (startCutReleaseEmail / waitForPublishedRelease in src/server/release-email.ts), so the restart dropped it. The record in .repoos/release-emails.json stayed `pending`, and `repoos restart` reported no in-flight work. It was sent by hand with POST /api/release/email/send.


## Desired UX

_What should the end experience be?_

## Acceptance criteria
- [ ] On startup, a `pending` release email record resumes waiting and sends once GitHub has published, without sending twice to anyone already in `sentTo`.
- [ ] If it can no longer be sent automatically, the user is told (attention item) instead of it staying silently pending.
- [ ] `repoos restart` lists a waiting release email as in-flight work.
- [ ] A test covers a restart between the release and GitHub publishing.

## Notes for AI
Start at src/server/release-email.ts (deliverCutReleaseEmail, getReleaseEmailRecord treats an orphaned pending record as failed on read, resendReleaseEmail). Use fake recipients and a fake sender in tests; never send real mail.

## Screenshots

![Inbox: npm mail for 0.5.101 arrived, no RepoOS release email](/api/tasks/1344/attachments/att_d281a81e-8d65-4953-9780-4ce5a616134d.png)

## Activity

- 2026-12-11T02:52:33Z · created · t@t
- 2026-12-11T02:52:34Z · screenshots
- 2026-12-11T02:52:35Z · needs_input
- 2026-12-11T02:52:36Z · body: Problem (added 1, removed 1)
- 2026-12-11T02:52:37Z · body: Acceptance criteria (added 4, removed 1)
- 2026-12-11T02:52:38Z · body: Notes for AI (added 1, removed 1)
- 2026-12-11T02:52:39Z · needs_input
- 2026-12-11T03:00:26Z · status inbox→ready
- 2026-12-11T03:00:27Z · cli_override, model_override
- 2026-12-11T03:00:28Z · status ready→active, branch
- 2026-12-11T03:08:56Z · body
- 2026-12-11T03:18:14Z · body
- 2026-12-11T03:40:16Z · body
- 2026-12-11T03:41:51Z · status active→review
- 2026-12-11T03:41:51Z · message_queued at 2026-12-11T03:41:51.156Z
- 2026-12-11T03:41:51Z · note: shots: skipped — the diff (8 changed paths) touches no capture target's globs — no UI change to capture
- 2026-12-11T03:44:25Z · note: review pass 1: good to go
- 2026-12-11T04:41:57Z · close-out gate completed in 1061s
- 2026-12-11T04:42:15Z · status done→done, release:success
- 2026-12-11T04:45:23Z · message_dropped: 1 queued message(s) discarded — task is done
