---
id: "1343"
title: "Human: verify Codex 0.175+ runs tools under RepoOS on the mini and certify it"
type: feature
status: inbox
hold: true
hold_reason: "needs a host with Codex 0.175+ after #1340 lands"
hold_at: "2026-12-10T20:24:13.478Z"
priority: p2
area: general
depends_on: ["1340"]
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-12-10T20:24:07Z"
updated_at: "2026-12-10T20:24:13Z"
---
## Problem

_What's broken or missing? Why does it matter?_

## Desired UX

_What should the end experience be?_

## Acceptance criteria

- [ ] ...

## Notes for AI

_Constraints, files to touch, things NOT to do._

## Step-by-step guide
Split from #1340: live verification needs a host with Codex 0.175+ (the engineer machine has 0.160).

1. On the mini, update RepoOS to a build that includes #1340.
2. Run `codex --version` and confirm it is 0.175 or newer.
3. Run `repoos doctor --probe codex --yes` and confirm the shell tool call passes.
4. Start one small Codex engineer task and confirm it runs commands.
5. If both pass, record that version in `src/core/agent-compatibility.json` (an agent can do this once you confirm).


## Activity

- 2026-12-10T20:24:07Z · created · t@t
- 2026-12-10T20:24:08Z · needs_input
- 2026-12-10T20:24:11Z · assigned_to
- 2026-12-10T20:24:11Z · needs_input
- 2026-12-10T20:24:12Z · body: Step-by-step guide (added)
- 2026-12-10T20:24:13Z · held, held-reason, held-at
