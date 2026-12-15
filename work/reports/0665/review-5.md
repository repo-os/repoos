---
task: "0665"
pass: 5
at: "2026-12-12T18:29:41.109Z"
agent: reviewer
cli: github copilot
model: gpt-6-luna
branch: feat/lifecycle-deletion-retention-orphan-clea
state: ok
tree_identity: "12fdc4381:"
---
## Verdict
needs some work — portability and eventual orphan cleanup remain explicitly unimplemented despite being acceptance criteria.

## Relevance
still relevant — attachment deletion, recovery, and portability behavior still needs to meet the task’s stated outcomes.

## Evidence
The engineering report’s source commit is on this branch; later commits are task/review bookkeeping, not implementation changes. No UI capture applies.

## Bugs
- **Class: nonportable cloud object identity** — `src/core/storage/neon.ts` hashes the absolute base directory for object keys, so a clone at a different path or a task worktree cannot resolve existing cloud attachments. `src/core/storage/neon.test.ts` asserts these paths produce different keys; docs acknowledge the failure rather than satisfying the portability criterion.
- **Class: missing orphan cleanup** — `docs/attachment-lifecycle.md` and `user-docs/configuration.md` state there is no orphan sweep and objects may persist indefinitely. The lifecycle test demonstrates a deleted task’s cloud object remains, but no detection or cleanup trigger exists, contrary to the expected eventual cleanup outcome.

No further findings of these classes were found after grepping: `baseDiscriminator`, `neonObjectKey` call sites and mapping tests; attachment storage providers and interface, task/input deletion callers, lifecycle docs and tests.

## Edge cases
Input deletion coverage calls `removeInputAttachments` directly; existing route code invokes it after deleting the record. Cleanup failure can leave remote objects behind, as documented.

## Suggestions
None found

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

