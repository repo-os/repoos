---
task: "0665"
pass: 7
at: "2026-12-12T22:03:24.593Z"
agent: reviewer
cli: codex
model: gpt-6-luna
branch: feat/lifecycle-deletion-retention-orphan-clea
state: ok
tree_identity: "1cb183a9e:"
---
## Verdict
needs some work — documented retention and recovery behavior remains incomplete or inconsistent with cleanup semantics.

## Relevance
still relevant — deletion, portability, and orphan recovery remain unresolved on the base branch.

## Evidence
None

## Bugs
- **Class: incomplete orphan cleanup** — [docs/attachment-lifecycle.md](/Users/nick/code/nick/repoos-worktrees/feat/lifecycle-deletion-retention-orphan-clea/docs/attachment-lifecycle.md) states there is no scheduled sweep or retry for failed deletions and pre-existing orphans. The acceptance criterion requires orphan cleanup to be documented and tested, including when sweeping occurs; deletion-triggered namespace cleanup does not cover those orphans, and no test demonstrates an orphan sweep.
- **Class: incomplete retention and recovery contract** — [docs/attachment-lifecycle.md](/Users/nick/code/nick/repoos-worktrees/feat/lifecycle-deletion-retention-orphan-clea/docs/attachment-lifecycle.md) says task deletion in cloud mode preserves local originals, but cleanup uses the effective provider. When cloud credentials are unavailable, [attachment-resilience.ts](/Users/nick/code/nick/repoos-worktrees/feat/lifecycle-deletion-retention-orphan-clea/src/core/attachment-resilience.ts) now makes removal a no-op, while a healthy cloud provider removes remote objects and keeps local mirrors. The tests do not cover failed credentials/provider cleanup or document that outcome; recovery after task deletion therefore depends on provider availability and whether remote deletion succeeded.
- **Class: portability key collision** — [neon.ts](/Users/nick/code/nick/repoos-worktrees/feat/lifecycle-deletion-retention-orphan-clea/src/core/storage/neon.ts) hashes the raw origin URL and only the last component of the attachment base. Different repositories with the same origin URL (for example, forks retaining an upstream origin) and same base name share a discriminator. This risks cross-repository namespace collisions; origin identity needs a repository-specific isolation rule or explicit stable repo identity.

No further findings of this class were found after grepping: Neon key derivation and legacy fallback, attachment cleanup callers in CLI and HTTP routes, resilient provider behavior, input cleanup, lifecycle and Neon tests, and lifecycle/configuration/storage docs.

## Edge cases
The round-2 engineering report is stale: its source tree predates the reviewed branch tip, so its claims are not evidence for this pass. No bare `node`, `npm`, or `npx` invocations were introduced.

## Suggestions
Add tests for cleanup when the cloud provider is unavailable and make the resulting recovery behavior explicit. The task also asks that clone/move behavior be tested; current tests cover stable key derivation, not end-to-end resolution from a clone or linked worktree.

## Verdict

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

