---
id: "1339"
title: "Human: prove the Mac offscreen render recipe on a JaiNotes Mac view on the mini (follow-up to #1327)"
type: chore
status: inbox
hold: true
hold_reason: "needs Nick on the Mac mini; follow-up to #1327"
hold_at: "2026-12-10T08:56:12.877Z"
priority: p2
area: general
depends_on: ["1327"]
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-12-10T08:55:53Z"
updated_at: "2026-12-10T08:56:12Z"
---
## Step-by-step guide
1. After #1327 lands, read user-docs/mac-runner-evidence.md and examples/mac-offscreen/ in this repo.
2. On the Mac mini (nick@mini), in the JaiNotes Mac repo, render one real JaiNotes Mac view with the offscreen recipe.
3. Attach the resulting image to this task and note any limits (fonts, windows, permissions).
4. If it works, add a line to the guide saying it is proven on JaiNotes; if not, file the gap as a task.

## Problem
#1327's acceptance criterion needed a JaiNotes Mac view rendered offscreen on the mini. That needs the owner's machine and the JaiNotes repo, so it was split out.

## Acceptance criteria
- [ ] One JaiNotes Mac view rendered with the recipe on the mini, image attached, limits noted

## Activity

- 2026-12-10T08:55:53Z · created · t@t
- 2026-12-10T08:55:58Z · needs_input
- 2026-12-10T08:56:10Z · assigned_to
- 2026-12-10T08:56:10Z · needs_input
- 2026-12-10T08:56:12Z · held, held-reason, held-at
