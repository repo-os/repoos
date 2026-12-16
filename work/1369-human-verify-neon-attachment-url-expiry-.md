---
id: "1369"
title: "Human: verify Neon attachment URL expiry against a real bucket"
type: chore
status: inbox
hold: true
priority: p1
area: server
story: Cloud attachment storage
depends_on: ["0662"]
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-12-15T14:49:10Z"
updated_at: "2026-12-16T12:42:22Z"
---
## Goal
Verify that a real private Neon bucket rejects a signed attachment URL after its expiry. Automated tests cover the signed parameters and expiry window; they do not establish provider enforcement.

## Step-by-step guide
1. With an authorized test account and private Neon bucket, upload a non-sensitive test attachment and request its download from RepoOS. Capture the redirect URL privately; do not paste it into the task or logs.
2. Confirm the URL returns the expected test file before the stated expiry.
3. Replay the same URL after its expiry, allowing for clock skew, and confirm the provider denies the request without returning file bytes.
4. Record the date, provider response statuses, expiry interval, and outcome here without recording credentials, signed URLs, or file contents. Clean up the test object.

## Acceptance criteria
A real provider response demonstrates success before expiry and denial after expiry, or the failure is documented for follow-up.

## Human task

_Assigned to a human, not an AI agent. No `## Notes for AI` is required here; the acceptance criteria are the human's checklist._

## Activity

- 2026-12-15T14:49:10Z · created · t@t
