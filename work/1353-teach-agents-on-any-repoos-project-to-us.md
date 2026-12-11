---
id: "1353"
title: Teach agents on any RepoOS project to use driver alerts (init template and docs)
type: chore
status: done
priority: p2
area: [core, docs]
depends_on: ["1352"]
merged_commit: e15ad6b95799d59e59b66bde5ec574f49b7277d6
assigned_to: ai
created_by: t@t
branch: feat/teach-agents-on-any-repoos-project-to-us
created_at: "2026-12-11T09:58:03Z"
updated_at: "2026-12-11T20:47:02Z"
last_close_out_gate_ms: 1382825
last_close_out_gate_at: "2026-12-11T19:42:42.885Z"
review_passes: 1
---
## Problem

`repoos watch --needs-driver` (#1348) is only described in the CLI reference. The AGENTS.md that `repoos init` creates does not mention it, so an agent driving another project will keep polling the board.

## Desired UX

An agent or human driving any RepoOS project learns that they can wait for alerts and how to do it.

## Acceptance criteria

- The AGENTS.md template in `src/commands/init.ts` has a short line telling a driving agent to use `repoos watch --needs-driver --once` instead of polling, as of the behaviour shipped by the alerts follow-up this task depends on.
- user-docs has a short how-to (run it in the background, act, run it again), reachable from the docs navigation so it appears in llms.txt and llms-full.txt.
- This repo's AGENTS.md driving section mentions it and stays under the size limit.

## Notes for AI

Keep it brief. Verify every flag against `repoos watch --help`.

## Activity

- 2026-12-11T09:58:03Z · created · t@t
- 2026-12-11T09:58:12Z · depends_on
- 2026-12-11T19:15:33Z · status inbox→ready
- 2026-12-11T19:15:34Z · status ready→active, branch
- 2026-12-11T19:17:34Z · body
- 2026-12-11T19:18:38Z · status active→review
- 2026-12-11T19:18:38Z · message_queued at 2026-12-11T19:18:38.591Z
- 2026-12-11T19:18:38Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-11T19:19:25Z · note: review pass 1: good to go
- 2026-12-11T19:42:42Z · close-out gate completed in 1383s
- 2026-12-11T19:43:04Z · status done→done, release:success
- 2026-12-11T20:47:02Z · message_dropped: 1 queued message(s) discarded — task is done
