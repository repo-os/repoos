---
id: "1342"
title: "Apply the starter-file wrapper on bee's ~/bin/emu (from #1329)"
type: chore
status: inbox
human_step_override: Agents must not edit ~/bin/emu on the shared host; the wrapper deployment is operator work.
priority: p3
area: infra
depends_on: ["1329"]
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-12-10T17:52:02Z"
updated_at: "2026-12-10T17:52:02Z"
---
Apply the #1329 reference wrapper change to the deployed `~/bin/emu` on bee: write /tmp/emu.starter.json (starter pid + ps start token + optional project) when `emu start` starts or reuses the device, and remove it on `emu stop`. See user-docs/shared-android-host.md for the exact wrapper. Agents must not edit ~/bin/emu on bee; this is a human step on the shared host.

## Human task

_Assigned to a human, not an AI agent. No `## Notes for AI` is required here; the acceptance criteria are the human's checklist._

## Activity

- 2026-12-10T17:52:02Z · created · t@t
- 2026-12-10T17:52:02Z · human-step override · Agents must not edit ~/bin/emu on the shared host; the wrapper deployment is operator work.
