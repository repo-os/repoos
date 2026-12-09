---
id: "1327"
title: Remote Mac runners cannot capture running-app screenshots; make UI evidence possible without a desktop session
type: feature
status: inbox
needs_input: true
needs_input_reason: underspecified
needs_input_detail: "empty sections: Problem, Acceptance criteria, Notes for AI; body under 400 characters (excluding original prompt)"
priority: p1
area: general
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-09T18:34:30Z"
updated_at: "2026-12-09T18:34:33Z"
---
## Problem
A remote Mac runner (the Mac mini used for JaiNotes Mac builds, reached over SSH) cannot produce screenshots of a running Mac app, so reviewers keep returning 'EVIDENCE-GAP-ONLY: running-app screenshots missing' and tasks loop for hours (JaiNotes #0189, #0191, #0201, #0203 on 2026-12-09/10, dozens of rounds). Diagnosed on the mini on 2026-12-10: (1) the user logged in at the console is a different account from the one the runner uses (peckjachowski vs nick) and its screen is locked, so the SSH account has no GUI session; (2) screencapture fails with 'could not create image from display' and the machine reports no display, i.e. it looks headless with no monitor or virtual display; (3) once those are fixed, macOS also needs a Screen Recording permission grant for the capturing process. Engineers reported 'no capturable display session' and could not get past it. On a developer's own Mac the same capture works only after the user approves a screen-recording prompt. Any RepoOS project with a native Mac or iOS app on a remote runner hits this.

## Desired UX

_What should the end experience be?_

## Acceptance criteria

- [ ] ...

## Notes for AI

_Constraints, files to touch, things NOT to do._

## Activity

- 2026-12-09T18:34:30Z · created · t@t
- 2026-12-09T18:34:31Z · needs_input
- 2026-12-09T18:34:33Z · body: Problem (added 1, removed 1)
