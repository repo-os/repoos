---
id: "1334"
title: "Cleanup: close or update stale held task #0848 (For Clients project showcase)"
type: chore
status: done
no_source_change: true
priority: p3
area: docs
merged_commit: d10b0248e606cece642ddb08eaec139b3b7d8c49
assigned_to: ai
created_by: t@t
branch: feat/cleanup-close-or-update-stale-held-task-
cli_override: cursor
model_override: composer-2.5
created_at: "2026-12-10T02:12:13Z"
updated_at: "2026-12-10T17:26:50Z"
last_close_out_gate_ms: 282068
last_close_out_gate_at: "2026-12-10T17:19:02.725Z"
review_passes: 1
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

## Report
Cleanup completed 2026-12-11 (task #1334).

**Decision:** **Update #0848, do not close.** The homepage “Built with RepoOS” section (six projects in `shared/projects.ts`, tasks #1311/#1315/#1316) is live and out of scope for #0848. The remaining deferral is a **For Clients–only** showcase on `/for-clients` when the human approves copy, layout, screenshots, and publish permission.

**#0848 changes (via `repoos update`, left `hold: true` / `assigned_to: human`):** Intent and scope narrowed to `/for-clients`; candidate list replaced with the six catalogue entries (DivotBar, Tiao, Neung, Laisen, JaiNotes, WifiPic); obsolete 2025 names called out as non-catalogue; prototype context notes nav to `/#built-with-repoos` until a dedicated For Clients grid exists; human step-by-step guide added.

**No code or deploy** in this task. When ready, the human unholds or spawns an engineer task citing #0848 with approved For Clients content only.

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
- 2026-12-10T16:41:59Z · body: Report (added)
- 2026-12-10T16:42:00Z · message_queued at 2026-12-10T16:42:00.090Z
- 2026-12-10T16:43:07Z · handoff_deferred: 2 queued message(s) must be read before review
- 2026-12-10T16:43:08Z · message_queued at 2026-12-10T16:43:08.374Z
- 2026-12-10T16:43:09Z · ↻ resuming engineer to read queued message
- 2026-12-10T16:43:09Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: RepoOS updated the main checkout instead of the worktree — checking the worktree state and fixing it. · stderr: (empty)
- 2026-12-10T16:43:10Z · message_delivered: 3 message(s)
- 2026-12-10T16:46:37Z · no_source_change
- 2026-12-10T16:54:00Z · engineer stopped by request
- 2026-12-10T16:56:01Z · orphaned run process stopped · pid 24682 · ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o ServerAliveInterval · cpu 0s · age 7m
- 2026-12-10T16:56:46Z · CTO nudge: held — handoff gate is running
- 2026-12-10T17:00:06Z · status active→review
- 2026-12-10T17:00:07Z · message_queued at 2026-12-10T17:00:07.125Z
- 2026-12-10T17:00:08Z · note: shots: skipped — visible change, no screenshots — the diff (3 changed paths) matches no capture target; configure a target or record a manual visual check
- 2026-12-10T17:01:01Z · note: review pass 1: good to go
- 2026-12-10T17:19:02Z · close-out gate completed in 282s
- 2026-12-10T17:19:31Z · status done→done, release:success
- 2026-12-10T17:26:50Z · message_dropped: 1 queued message(s) discarded — task is done
