---
id: "1364"
title: "Human: physical-device release checklist for the native Hub (biometrics, safe areas, OTP, deep links, notifications)"
type: chore
status: inbox
priority: p3
area: mobile
depends_on: ["0300"]
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-12-12T19:38:37Z"
updated_at: "2026-12-12T19:38:44Z"
---
## Problem
The native Hub needs a short checklist for what only a real phone can verify before a release: biometrics, keyboard and safe-area layout, OTP sign-in, deep links, and notification handoff. Split from #0300 because it needs real hardware.

## Step-by-step guide
1. After #0300 lands, read its test docs to see what the emulator and simulator already cover.
2. Write the list of checks only a real phone can do, with exact steps and expected results for each.
3. Run it once on a real Android phone and an iPhone and note anything that differs.

## Acceptance criteria
- [ ] A concise checklist covers biometrics, keyboard/safe-area layout, OTP auth, deep links and notification handoff, with one run recorded.

## Notes for AI
Do not start this; it needs a human with a real device.

## Activity

- 2026-12-12T19:38:37Z · created · t@t
- 2026-12-12T19:38:44Z · assigned_to
