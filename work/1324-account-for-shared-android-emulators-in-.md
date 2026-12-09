---
id: "1324"
title: Account for shared Android emulators in host heavy-job scheduling
type: chore
status: inbox
needs_input: true
needs_input_reason: underspecified
needs_input_detail: "missing sections: Problem, Acceptance criteria, Notes for AI"
priority: p2
area: infra
depends_on: ["1323"]
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-09T15:48:03Z"
updated_at: "2026-12-09T16:40:53Z"
---
Assess how a running shared Android emulator can count toward the host-wide heavy-job budget across RepoOS projects without double-counting or deadlocking emulator-backed checks. Define lifecycle, discovery, stale-holder recovery, and tests; preserve the existing pressureGuard verdict and thresholds unless separately justified. See docs/memory-pressure-guard.md and user-docs/shared-android-host.md.

## Problem
Several RepoOS projects on one host (bee) each run Android checks. A shared headless emulator (the `emu` wrapper from #1323) is a heavy process, but RepoOS's resource-pressure guard does not know about it, so a host can be pushed into memory pressure or an emulator freeze by checks that each looked cheap. Today the guard only sees its own jobs, and an emulator shared by several projects must count once, not once per project.

Follow-up from #1323, which records the decision and the reference setup in `user-docs/shared-android-host.md` (lands with #1323).


## Activity

- 2026-12-09T15:48:03Z · created · t@t
- 2026-12-09T15:48:05Z · needs_input
- 2026-12-09T16:40:53Z · body: Problem (added)
