---
id: "1348"
title: "repoos watch --needs-driver: wake a driving agent only when the board needs action"
type: feature
status: done
priority: p2
area: core
merged_commit: 7b8e0bc5de588a056d7cb8ceb8796b06abc635ee
assigned_to: ai
created_by: t@t
branch: feat/repoos-watch-needs-driver-wake-a-driving
created_at: "2026-12-11T08:10:08Z"
updated_at: "2026-12-11T09:54:25Z"
last_close_out_gate_ms: 713144
last_close_out_gate_at: "2026-12-11T09:46:15.467Z"
review_passes: 3
review_rounds: 2
routing_switches: 1
routing_escalations: 1
---
## Problem

A driving agent (Claude Code, Codex, or another external session) has to poll the board on a timer to learn that something needs it. Most polls find nothing changed, which wastes tokens, and real problems wait until the next poll. `repoos watch` already streams board events (#0728) but includes routine noise, so it can't be used as a wake-up signal.

## Desired UX

`repoos watch --needs-driver` stays silent until something needs action, then prints one line per item saying what happened and which task. A driver runs it in the background and is woken by its output. It is harness-agnostic: RepoOS does not need to know which agent is listening.

## Acceptance criteria

- It emits only for: a task in review that is ready to land; an engineer that is stuck, crashed or needs input; a failed or timed-out close-out; and nothing running while eligible work could start.
- Routine events (stats, progress, ordinary task updates) print nothing. The same unresolved item is not repeated on every event.
- Items already waiting when the command starts are printed once, so nothing is missed between runs.
- `--once` exits after the first item (or batch), so a harness that is woken by process exit can use it. `--json` works.
- Tests cover each trigger, the silence case and de-duplication.
- `docs/board-events-contract.md`, `docs/driver-notes.md` and `user-docs/cli.md` describe it.

## Notes for AI

Start at `src/commands/watch.ts` and `src/server/board-events.ts`; reuse the logic behind `repoos driver brief` and `repoos landable` rather than writing a second definition of "needs action". No new UI.

## Activity

- 2026-12-11T08:10:08Z · created · t@t
- 2026-12-11T08:10:18Z · status inbox→ready
- 2026-12-11T08:10:19Z · status ready→active, branch
- 2026-12-11T08:21:12Z · body
- 2026-12-11T08:26:00Z · CTO nudge: held — handoff gate is running
- 2026-12-11T08:26:31Z · status active→review
- 2026-12-11T08:26:31Z · message_queued at 2026-12-11T08:26:31.483Z
- 2026-12-11T08:26:31Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T08:27:55Z · note: review pass 1: needs some work
- 2026-12-11T08:27:55Z · status review→active
- 2026-12-11T08:27:57Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T08:31:40Z · message_delivered: 1 message(s)
- 2026-12-11T08:42:11Z · body
- 2026-12-11T08:43:26Z · CTO nudge: held — handoff gate is running
- 2026-12-11T08:44:01Z · message_queued at 2026-12-11T08:44:01.926Z
- 2026-12-11T08:46:00Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T08:47:07Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-11T08:47:08Z · message_delivered: 1 message(s)
- 2026-12-11T08:54:49Z · body
- 2026-12-11T08:55:37Z · status active→review
- 2026-12-11T08:55:43Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T09:09:27Z · note: review pass 2: needs some work
- 2026-12-11T09:09:28Z · message_queued at 2026-12-11T09:09:28.805Z
- 2026-12-11T09:09:29Z · status review→active
- 2026-12-11T09:09:30Z · message_queued at 2026-12-11T09:09:30.569Z
- 2026-12-11T09:09:32Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-11T09:12:40Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-11T09:12:43Z · message_delivered: 2 message(s)
- 2026-12-11T09:21:39Z · body
- 2026-12-11T09:22:32Z · status active→review
- 2026-12-11T09:22:35Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T09:23:35Z · message_queued at 2026-12-11T09:23:35.208Z
- 2026-12-11T09:24:20Z · note: review pass 3: good to go
- 2026-12-11T09:46:15Z · close-out gate completed in 713s
- 2026-12-11T09:46:35Z · status done→done, release:success
- 2026-12-11T09:54:25Z · message_dropped: 1 queued message(s) discarded — task is done
