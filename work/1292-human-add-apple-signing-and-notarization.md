---
id: "1292"
title: "Human: add Apple signing and notarization secrets for RepoOS Hub"
type: chore
status: inbox
priority: p2
area: macos
story: MacOS Native App
assigned_to: human
created_by: t@t
branch: ""
created_at: "2026-11-26T16:27:28Z"
updated_at: "2026-11-29T13:40:23Z"
---
## Problem
The Mac Hub download is not signed with a Developer ID or notarized, so macOS blocks its first launch until the person uses **Open Anyway**. Since #1295 releases attach `RepoOSHub.dmg` without notarization while no notarization credential exists. #0576 wrote the setup instructions only; an authorized maintainer has to create the certificate and secrets.

**Order matters.** Setting `APPLE_TEAM_ID` or any notarization secret switches notarization on in the release workflow. Before #0578 lands the app is not signed for it, so the release would fail and publish no Mac download.

## Step-by-step guide
Full instructions are in `docs/macos-hub-release.md`, under "Signing and notarization credentials". Never paste a secret value into a task, chat, commit or log. Add secrets in GitHub under Settings → Secrets and variables → Actions.

Part A (you can do this now):

1. Confirm you have Apple Developer Program access with the Account Holder role, and admin access to the repo-os/repoos repository.
2. Follow "Provision the Developer ID certificate" steps 1–7 to create the **Developer ID Application** certificate and export it as a password-protected `.p12`.
3. Add only `MACOS_CERTIFICATE` and `MACOS_CERTIFICATE_PASSWORD`. Do **not** add `APPLE_TEAM_ID` or any notarization secret yet, even where the document lists them together.

Part B (only after #0577 and #0578 are done and merged, and released):

4. Add `APPLE_TEAM_ID` together with exactly one notarization set: `APPLE_ID` and `APPLE_APP_SPECIFIC_PASSWORD`, or `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER_ID`. Follow "Provision notarization credentials". Add them in one sitting; a partial set fails a release.
5. Record which path you chose in this task (not the values).
6. Follow "Secure cleanup of temporary files".
7. Run the macOS Hub workflow on an existing tag that includes #0578, with `dry_run` enabled, and confirm signing, notarization, stapling and verification pass. If it fails, remove the Part B secrets before the next release.
8. Run it again without `dry_run` and confirm `RepoOSHub.dmg` is attached to the release.


## Acceptance criteria

- The signing secrets and exactly one notarization set exist in repository Actions secrets.
- The chosen notarization path is recorded here, without values.
- A dry run passes after #0577 and #0578 have landed.
- `RepoOSHub.dmg` is attached to a release and opens on a Mac without a developer-verification warning.

## Human task

_Assigned to a human, not an AI agent. No `## Notes for AI` is required here; the acceptance criteria are the human's checklist._

## Activity

- 2026-11-26T16:27:28Z · created · t@t
- 2026-11-29T13:40:22Z · body: Problem (added 2, removed 2)
- 2026-11-29T13:40:23Z · body: Step-by-step guide (added 7, removed 5)
