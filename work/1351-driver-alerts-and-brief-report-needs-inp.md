---
id: "1351"
title: "Driver alerts and brief report \"needs input\" for tasks that are already done"
type: bug
status: active
needs_input: true
needs_input_reason: dev-error
needs_input_detail: "Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)"
debug_tldr: "Engineer hit its Codex usage limit — switch to another agent or wait for the limit reset, then resume the task."
debug_tldr_at: "2026-12-11T09:57:23Z"
debug_tldr_key: "dev-error|Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)"
priority: p2
area: core
assigned_to: ai
created_by: t@t
branch: feat/driver-alerts-and-brief-report-needs-inp
cli_override: cursor
model_override: composer-2.5
created_at: "2026-12-11T09:56:24Z"
updated_at: "2026-12-11T09:57:33Z"
dev_error_count: 3
engineer_crash_log: "[{\"cli\":\"codex\",\"model\":\"gpt-6.1-terra\",\"at\":\"2026-12-11T09:56:57.707Z\",\"kind\":\"dev-error\"},{\"cli\":\"codex\",\"model\":\"gpt-6.1-terra\",\"at\":\"2026-12-11T09:57:11.869Z\",\"kind\":\"dev-error\"},{\"cli\":\"codex\",\"model\":\"gpt-6.1-terra\",\"at\":\"2026-12-11T09:57:18.723Z\",\"kind\":\"dev-error\"}]"
engineer_failover: "{\"cli\":\"opencode\",\"model\":\"opencode-go/deepseek-v4.1-flash\"}"
---
## Problem

Right after #1348 landed, `repoos watch --needs-driver` printed "needs input" for tasks that finished long ago (#0151, #0155, #0253, #0594, #0961, #0962 are all `done`). It also lists human-assigned and underspecified inbox tasks that no driver can act on. On a first run this was 16 of 17 lines.

## Desired UX

A driver is only alerted to things it can still act on.

## Acceptance criteria

- No needs-input item for a task that is done or archived, in both `repoos watch --needs-driver` and `repoos driver brief`.
- `watch --needs-driver` does not alert for human-assigned or held tasks, or inbox tasks nobody has started.
- A task whose engineer is waiting on input during active or review work is still reported.
- Tests cover each case.

## Notes for AI

See the "needs input" loop in `src/core/driver-brief.ts` (it only skips archived tasks) and `src/commands/watch.ts`.

## Activity

- 2026-12-11T09:56:24Z · created · t@t
- 2026-12-11T09:56:29Z · status inbox→ready
- 2026-12-11T09:56:31Z · status ready→active, branch
- 2026-12-11T09:56:57Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:56:57Z · engineer crash recovery: resuming codex + gpt-6.1-terra (1/3 crashes in 30m) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:07Z · needs_input
- 2026-12-11T09:57:11Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:11Z · engineer crash recovery: resuming codex + gpt-6.1-terra (2/3 crashes in 30m) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:13Z · needs_input
- 2026-12-11T09:57:18Z · agent exited with an error (codex) · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:18Z · engineer crash recovery: switched codex + gpt-6.1-terra → opencode + opencode-go/deepseek-v4.1-flash after 3/3 crashes in 30m · Reading additional input from stdin... Open Raw CLI error for details. (CLI: Reading additional input from stdin...)
- 2026-12-11T09:57:33Z · cli_override, model_override
