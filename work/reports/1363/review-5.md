---
task: "1363"
pass: 5
at: "2026-12-16T11:01:45.212Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/release-email-drop-the-duplicate-full-re
state: ok
tree_identity: "9d9e01585:"
---
## Verdict
good to go — no blocking defects; acceptance criteria are met and code landing preflight passes (task-file conflict is close-out-resolved).

## Relevance
still relevant — `main` still renders the duplicate Full release notes section; this change is worth landing.

## Evidence
None (shots skipped: no UI capture target; the engineering report's fixture-render check matches the regenerated v0.5.103 samples). Earlier pass-4 findings on stale samples and configuration docs are fixed: v0.5.93 samples are dropped, v0.5.103 samples show TL;DR, five Highlights, the 1-more line with link, Known issues and Links, and `docs/releases.md` plus `user-docs/configuration.md` describe the new layout.

## Bugs
None found
No further findings of this class were found after grepping: `src/server/release-email.ts` (`currentSummary`, `summarizeReleaseNotes`, record/send/resend/preview callers), `src/ui-app/tests/release-email.test.ts`, release-email fixtures, `docs/releases.md`, `docs/release-email-samples/*`, `user-docs/configuration.md`, `src/core/config.ts` release-email description, and the diff for bare `node`/`npm`/`npx`.

## Edge cases
- Additional-change count is derived from `noteItems(notes).length` minus rendered highlights, so it matches the five-item cap and the v3 summary path; v2 and unversioned stored summaries are recomputed by `currentSummary`. Without `release.repository` the count is shown without a link, matching the existing absent-Links behavior.
- Notes that `noteItems` filters entirely (merge/WIP/checkpoint lines only) yield the "No user-facing changes" TL;DR and no Highlights, consistent with the summary model.

## Suggestions (non-blocking)
- The Settings description in `src/core/config.ts` ("Email the team when a release goes out, with the release notes and known issues") still says "the release notes" rather than highlights plus the release-page link; updating that wording would finish the doc sweep.
- The stale-sample test only asserts the old headings are absent and Highlights is present; asserting the sample equals `renderReleaseEmail` output would catch future drift.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

