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
updated_at: "2026-12-10T17:52:25Z"
---
Apply the #1329 reference wrapper change to the deployed `~/bin/emu` on bee: write /tmp/emu.starter.json (starter pid + ps start token + optional project) when `emu start` starts or reuses the device, and remove it on `emu stop`. Agents must not edit ~/bin/emu on bee; this is a human step on the shared host.

## Step-by-step guide

1. On bee, open `~/bin/emu` and compare it with the reference wrapper in [user-docs/shared-android-host.md](user-docs/shared-android-host.md) (branch `feat/reclaim-an-orphaned-shared-android-emula`, task #1329).
2. Add `write_starter()` (writes `/tmp/emu.starter.json` with `EMU_STARTER_PID`, `EMU_STARTER_START_TOKEN`, optional `EMU_STARTER_PROJECT`) and call it on both the reuse path and after a fresh start reaches `sys.boot_completed = 1`.
3. Make `emu stop` remove `/tmp/emu.starter.json` before `emu kill`.
4. Verify `python3` is available on bee (the JSON quoting uses it) and `/tmp/emu.starter.json` is gone when the device is stopped.
5. Report back: the deployed wrapper diff (or a paste of `cat ~/bin/emu`), and the output of one `EMU_STARTER_PID=61079 EMU_STARTER_START_TOKEN=whatever emu start` + `emu status` + `emu stop` cycle while no device is in use.

## Activity

- 2026-12-10T17:52:02Z · created · t@t
- 2026-12-10T17:52:02Z · human-step override · Agents must not edit ~/bin/emu on the shared host; the wrapper deployment is operator work.
- 2026-12-10T17:52:25Z · body: Step-by-step guide (added); Human task (removed)
