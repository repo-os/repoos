---
id: "1365"
title: "Human: provision and verify Sparkle updates for RepoOS Hub"
type: feature
status: inbox
hold: true
priority: p1
area: macos
depends_on: ["0580"]
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-12-12T19:39:52Z"
updated_at: "2026-12-12T19:39:52Z"
---
## Step-by-step guide

1. Generate the production EdDSA key pair with Sparkle generate_keys on a trusted machine. Keep a secure backup of the private key and configure it as the GitHub Actions secret SPARKLE_PRIVATE_KEY; never post the private key to a task or commit it.
2. Supply the matching public key for the Hub release build and verify it is embedded in the signed application before publishing.
3. After the Apple credentials in #1292 are provisioned, run a signed and notarized release and verify the appcast asset and full update flow on a real Mac, including the Check for Updates menu and automatic prompt. Record the release and observed results here.
4. Follow docs/macos-hub-release.md for key handling and rotation.

## Human task

_Assigned to a human, not an AI agent. No `## Notes for AI` is required here; the acceptance criteria are the human's checklist._

## Activity

- 2026-12-12T19:39:52Z · created · t@t
