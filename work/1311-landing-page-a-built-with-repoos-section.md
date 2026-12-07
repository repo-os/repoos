---
id: "1311"
title: "Landing page: a Built with RepoOS section for divot, Tiao, neung, Laisen and JaiNotes"
type: feature
status: review
priority: p3
area: landing
assigned_to: ai
created_by: t@t
branch: feat/landing-page-a-built-with-repoos-section
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-06T14:09:27Z"
updated_at: "2026-12-07T02:29:13Z"
---
## Problem

The landing page does not show what can be built with RepoOS. Nick has built several apps with it and wants them highlighted.

## Desired UX

A "Built with RepoOS" section on the landing page with one card per app: name, a one-line description and a link where there is a public one.

## Acceptance criteria

- The landing page has a "Built with RepoOS" section listing divot, Tiao, neung, Laisen and JaiNotes (Nick approved these five for public display).
- Each description and link comes from that app's own repo or from Nick; nothing is invented. Where a fact is missing, the task is marked needs-input and asks Nick.
- No other projects are shown.
- Works on phone and desktop widths, in light and dark.

## Notes for AI

- Landing site code is in `landing/`.
- No other new UI.

## Activity

- 2026-12-06T14:09:27Z · created · t@t
- 2026-12-06T14:43:04Z · cli_override, model_override
- 2026-12-06T14:43:08Z · status inbox→ready
- 2026-12-06T14:43:14Z · status ready→active, branch
- 2026-12-07T02:29:13Z · status active→review
