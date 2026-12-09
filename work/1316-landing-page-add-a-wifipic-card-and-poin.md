---
id: "1316"
title: "Landing page: add a WifiPic card and point divot and JaiNotes at their sites"
type: feature
status: active
priority: p2
area: landing
assigned_to: ai
created_by: t@t
branch: feat/landing-page-add-a-wifipic-card-and-poin
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-09T03:29:02Z"
updated_at: "2026-12-09T03:30:14Z"
---
## Problem

The "Built with RepoOS" section (`builtProjects` in `landing/src/App.vue`) has five cards, which leaves a gap in the three-column grid. divot links to GitHub instead of its own site and JaiNotes has no link.

## Desired UX

Six cards filling a 3x2 grid, each with a "Visit" link to the project's own landing page.

## Acceptance criteria
- A sixth card, after JaiNotes: name "WifiPic", description "An Android app: photograph a Wi-Fi sign, check the details, and connect.", url `https://wifipic.jachowski.fyi`.
- JaiNotes has url `https://jainotes.jachowski.fyi`.
- The "divot" card is renamed "DivotBar" and its url is `https://divotbar.app` (not the GitHub page).
- Every one of the six cards shows its app's icon next to the name, all at the same size (about 44px) with the same rounded corners, in light and dark themes, at phone and desktop widths.
- Icons are the real app icons attached to this task (see Icons below), committed under `landing/public/projects/`. Do not redraw or substitute them.
- No other change to descriptions, order or layout. Update tests that assert the project list.


## Notes for AI

Nick asked for these addresses on 9 Dec and is putting the sites up himself. `wifipic.jachowski.fyi`, `jainotes.jachowski.fyi` and `divotbar.app` not resolving yet is expected: do not treat it as a defect or remove the links.

## Activity

- 2026-12-09T03:29:02Z · created · t@t
- 2026-12-09T03:29:04Z · cli_override, model_override
- 2026-12-09T03:29:07Z · status inbox→ready
- 2026-12-09T03:29:09Z · status ready→active, branch
- 2026-12-09T03:30:14Z · body: Acceptance criteria (added 3, removed 1)
- 2026-12-09T03:30:14Z · message_queued at 2026-12-09T03:30:14.210Z
