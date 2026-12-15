---
task: "1363"
pass: 4
at: "2026-12-15T17:18:51.496Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/release-email-drop-the-duplicate-full-re
state: ok
tree_identity: "0f39e2a73:"
---
## Verdict
needs some work — checked-in release-email samples and config docs still describe the old full-notes layout

## Relevance
still relevant — the duplicate Full release notes section is still rendered by `main`'s release email; this change is worth landing once the docs are refreshed.

## Evidence
None

## Bugs
- **Class: stale email-layout docs** — `docs/release-email-samples/v0.5.93.html` and `docs/release-email-samples/v0.5.93.txt` are checked-in renders of the release email (updated in #1287 as the email's visual artifact) and were not regenerated: they still contain `Full release notes` / `FULL RELEASE NOTES` and the old TL;DR that repeats highlight bullets. `user-docs/configuration.md` ("Release emails") still says the email carries "the release notes" rather than highlights plus the release-page link. Acceptance criterion "docs that describe the email layout are updated" is only met in `docs/releases.md`.
No further findings of this class were found after grepping: `docs/releases.md`, `docs/release-email-samples/*`, `user-docs/configuration.md`, `user-docs/cli.md`, `src/cli/help.ts`, release-email fixture/test registrations, and the branch diff for bare `node`/`npm`/`npx`.

## Edge cases
- Without `release.repository`, additional changes are counted but the "more changes" line has no release-page link (the Links block is also absent), which matches existing link behavior.
- Saved v2 summaries are refreshed through `currentSummary` on record, send, resend and preview paths; v3 summaries are reused. `noteItems` dedupes by name so the additional-change count matches the highlight cap.
- No PNG capture exists (`shots: skipped`); the engineering report records a fixture-render check of v0.5.103 naming the subject, one-line TL;DR, five Highlights, the 1-more line with link, Known issues and links.

## Suggestions
Regenerate `docs/release-email-samples/v0.5.93.{html,txt}` from the new renderer and consider a test asserting the sample matches `renderReleaseEmail`, so future email layout changes cannot silently leave them stale.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

