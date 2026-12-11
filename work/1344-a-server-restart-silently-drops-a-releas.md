---
id: "1344"
title: A server restart silently drops a release email that is waiting for GitHub to publish
type: bug
status: inbox
needs_input: true
needs_input_reason: underspecified
needs_input_detail: "empty sections: Problem, Acceptance criteria, Notes for AI; body under 400 characters (excluding original prompt)"
priority: p2
area: server
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-11T02:52:33Z"
updated_at: "2026-12-11T02:52:36Z"
---
## Problem
v0.5.101 was released at 2026-12-10T22:44:30Z and the server was restarted about a minute later. The release email never arrived: the wait for GitHub to publish assets runs only in memory (startCutReleaseEmail / waitForPublishedRelease in src/server/release-email.ts), so the restart dropped it. The record in .repoos/release-emails.json stayed `pending`, and `repoos restart` reported no in-flight work. It was sent by hand with POST /api/release/email/send.


## Desired UX

_What should the end experience be?_

## Acceptance criteria

- [ ] ...

## Notes for AI

_Constraints, files to touch, things NOT to do._

## Screenshots

![Inbox: npm mail for 0.5.101 arrived, no RepoOS release email](/api/tasks/1344/attachments/att_d281a81e-8d65-4953-9780-4ce5a616134d.png)

## Activity

- 2026-12-11T02:52:33Z · created · t@t
- 2026-12-11T02:52:34Z · screenshots
- 2026-12-11T02:52:35Z · needs_input
- 2026-12-11T02:52:36Z · body: Problem (added 1, removed 1)
