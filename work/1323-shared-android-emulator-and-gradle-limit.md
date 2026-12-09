---
id: "1323"
title: Shared Android emulator and Gradle limits for hosts that run several RepoOS projects
type: chore
status: inbox
needs_input: true
needs_input_reason: underspecified
needs_input_detail: "empty sections: Problem, Acceptance criteria, Notes for AI; body under 400 characters (excluding original prompt)"
priority: p2
area: general
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-09T15:40:57Z"
updated_at: "2026-12-09T15:40:59Z"
---
## Problem
On one host (bee) several RepoOS projects (JaiNotes, Tiao, tuk-driver, wifipic) build and test native Android apps at the same time. Each agent can start its own emulator and its own Gradle daemons. Memory and swap filled up (about 20 of 28 GB used, 4 GB swap full, 4 separate Gradle daemons of 1.4 to 3 GB each) and the headless emulator froze with 'System UI isn't responding'. RepoOS has no guidance telling agents or new projects how to share an emulator or keep Gradle in check, so every project rediscovers this.

## Desired UX

_What should the end experience be?_

## Acceptance criteria

- [ ] ...

## Notes for AI

_Constraints, files to touch, things NOT to do._

## Activity

- 2026-12-09T15:40:57Z · created · t@t
- 2026-12-09T15:40:58Z · needs_input
- 2026-12-09T15:40:59Z · body: Problem (added 1, removed 1)
