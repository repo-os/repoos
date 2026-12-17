---
task: "0662"
pass: 6
at: "2026-12-12T22:05:59.645Z"
agent: reviewer
cli: codex
model: gpt-6-luna
branch: feat/authorized-serve-path
state: ok
tree_identity: "fcd923f7c:"
---
## Verdict
needs some work — Instance isolation is optional, and expiry replay is only simulated in the test.

## Relevance
still relevant — Cloud attachment reads still need authorization and isolation between repositories and RepoOS instances.

## Evidence
None

## Bugs
- **Class: Instance isolation** — [src/core/storage/neon.ts](/Users/nick/code/nick/repoos-worktrees/feat/authorized-serve-path/src/core/storage/neon.ts) derives object keys from the base directory and optional credential prefix, but adds no required instance identity. Two RepoOS instances using the same repository path, bucket, credentials, and default or shared prefix address the same objects. The cross-instance test changes the prefix, so it does not cover that case.
- **Class: Expiry verification** — [src/core/storage/neon.test.ts](/Users/nick/code/nick/repoos-worktrees/feat/authorized-serve-path/src/core/storage/neon.test.ts) tests expiry with a local `replay` function that returns 403 based on its own timestamp comparison; it never verifies that the URL is rejected by the provider after expiry. The expiry parameter check alone does not meet the replay-after-expiry test criterion.
No further findings of this class were found after grepping: Neon key mapping and provider construction, credential prefix handling, task/input attachment URL callers, SigV4 signing, and storage tests.

## Edge cases
The prior review-5 finding about URL expiry verification remains. The supplied engineering report is stale and does not describe this implementation; no current-round report is present. The server-computed landing checklist reports only the task’s own work file conflict, which close-out resolves from main.

## Suggestions
None

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

