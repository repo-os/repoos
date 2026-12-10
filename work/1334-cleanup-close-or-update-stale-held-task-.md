---
id: "1334"
title: "Cleanup: close or update stale held task #0848 (For Clients project showcase)"
type: chore
status: active
priority: p3
area: docs
assigned_to: ai
created_by: t@t
branch: feat/cleanup-close-or-update-stale-held-task-
cli_override: cursor
model_override: composer-2.5
created_at: "2026-12-10T02:12:13Z"
updated_at: "2026-12-10T16:39:43Z"
---
## Problem
#0848 is a human-held KIV task ("add a Built with RepoOS project showcase to For Clients when content is ready"). Since then the repoos.org homepage shipped a Built with RepoOS section with six approved projects (#1315, #1316). The task text lists different candidates and may mislead the next driver.

## Desired UX
The board shows an accurate record: #0848 either updated to what is still deferred (the For Clients page only) or closed as superseded.

## Acceptance criteria
- [ ] Read #0848 and the landing page; update its body to the real remaining scope (For Clients page only) with the six current projects, or recommend closing it in the report
- [ ] Do not implement the showcase and do not publish anything; the human holds that content decision
- [ ] Use `repoos update` for task changes, never hand-edit work/*.md

## Notes for AI
Tiny task: a task-metadata edit plus a report. Leave it `held` and assigned to the human.

## Activity

- 2026-12-10T02:12:13Z · created · t@t
- 2026-12-10T16:24:24Z · cli_override, model_override
- 2026-12-10T16:24:27Z · status inbox→ready
- 2026-12-10T16:24:30Z · status ready→active, branch
- 2026-12-10T16:30:52Z · body
- 2026-12-10T16:35:55Z · message_queued at 2026-12-10T16:35:55.334Z
- 2026-12-10T16:36:47Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T16:38:57Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-10T16:39:01Z · message_delivered: 1 message(s)
- 2026-12-10T16:39:43Z · message_queued at 2026-12-10T16:39:43.009Z
