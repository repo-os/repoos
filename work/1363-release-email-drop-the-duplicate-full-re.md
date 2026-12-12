---
id: "1363"
title: "Release email: drop the duplicate Full release notes section"
type: chore
status: inbox
needs_input: true
needs_input_reason: underspecified
needs_input_detail: "missing sections: Problem, Notes for AI"
priority: p2
area: server
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-12T18:29:36Z"
updated_at: "2026-12-12T18:29:44Z"
---
## Goal
In the v0.5.103 release email the "Highlights" and "Full release notes" sections repeat the same bullets (and the TL;DR repeats the first two as well). Nick asked to drop "Full release notes" from the email and keep Highlights.

## Acceptance criteria
- The release email (HTML and plain text) no longer renders a "Full release notes" section; Highlights, Known issues and the GitHub/Changelog links stay, so nothing is lost.
- When the notes hold items that Highlights leaves out (Highlights caps the count), the email says how many more and links to the release page instead of repeating the list.
- The release page / CHANGELOG still carry the full notes; only the email changes.
- TL;DR no longer repeats the Highlights bullets word for word (shorten it to one sentence or drop it when the notes are short).
- Tests in src/ui-app/tests/release-email.test.ts and the fixtures cover the new shape; docs that describe the email layout are updated.

## Problem
The v0.5.103 release email shows the same bullets three times: the TL;DR, then Highlights, then Full release notes. Readers see duplicate text and the email feels padded.


## Activity

- 2026-12-12T18:29:36Z · created · t@t
- 2026-12-12T18:29:37Z · needs_input
- 2026-12-12T18:29:44Z · body: Problem (added)
