---
task: "0662"
pass: 5
at: "2026-12-12T18:29:39.433Z"
agent: reviewer
cli: github copilot
model: gpt-6-luna
branch: feat/authorized-serve-path
state: ok
tree_identity: "de553f657:"
---
## Verdict
needs some work — Private-bucket enforcement and the required isolation and expiry negative tests are missing.

## Relevance
still relevant — Cloud attachment reads still need live authorization and isolation between repositories and RepoOS instances.

## Evidence
None

## Bugs
- **Class: Cloud attachment isolation and expiry** — `src/core/storage/neon.ts` signs URLs but does not ensure the bucket is private. The key-isolation test in `src/core/storage/neon.test.ts` only compares generated keys; it does not test that cross-repository or cross-instance requests are rejected, or fail if a serving-path isolation check is removed. The expiry test checks signed URL parameters, not that replay after expiry fails. Add the required negative tests and verify private-bucket behavior.
No further findings of this class were found after grepping: attachment handlers, authorization helper, reference resolver, provider key mapping and signing, and their tests.

## Edge cases
The earlier engineering report is stale and does not describe this implementation; no current-round engineering report is available. The latest prior review found isolation and expiry gaps; those remain despite the new signing and key-comparison test. No visible UI change requires screenshot review.

## Suggestions
None

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

