---
id: "1371"
title: "Verify Neon presigned-URL expiry against a real bucket (human step for #0662)"
type: chore
status: inbox
needs_input: true
needs_input_reason: underspecified
needs_input_detail: "missing sections: Acceptance criteria, Notes for AI"
priority: p2
area: core
depends_on: ["0662"]
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-16T11:42:30Z"
updated_at: "2026-12-16T11:42:31Z"
---
## Problem
#0662's tests check that an expired presigned attachment URL is rejected using a local timestamp check. They cannot prove the provider (the real Neon bucket) rejects an expired URL. That needs a real bucket and credentials.

## Step-by-step guide
1. With real Neon test-bucket credentials, upload a small test attachment through RepoOS.
2. Request its temporary URL and confirm it downloads before expiry.
3. Wait past the configured expiry (default 300 seconds) and request the same URL again.
4. Confirm the bucket answers 403 (or equivalent), and note the result on this task.

## Activity

- 2026-12-16T11:42:30Z · created · t@t
- 2026-12-16T11:42:31Z · needs_input
