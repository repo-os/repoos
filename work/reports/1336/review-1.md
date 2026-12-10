---
task: "1336"
pass: 1
at: "2026-12-10T14:46:08.255Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/allowlist-edits-are-very-slow-in-agents-
state: ok
tree_identity: "b80125a3b:d42d984767"
---
## Verdict
`needs some work` — Group pause/resume can show a false success toast, and overlapping background jobs can push stale group state over SSH.

## Relevance
`still relevant` — The blocking API was the real latency source; background propagation with poll/retry matches the spec.

## Evidence
None

## Bugs
- **Class: premature consumer of partial API response** — `BudgetControlsPanel.vue` `runGroupMutation` counts failures from `lastResults` right after the fast mutation response; `startPropagation` still has `results: []` until tailnet discovery runs (`budget-allowlist-groups.ts`), so `failed === 0` and the success toast fires before remote outcomes exist.
- **Class: overlapping propagation lifecycle** — `startPropagation` replaces `propagations` but does not cancel the previous async job; an in-flight job keeps SSHing an older `group` snapshot if the user mutates again during propagation (`mutateAllowlistGroup` ~294, `retryAllowlistGroupPropagation` ~452).

No further findings of this class were found after grepping: `BudgetControlsPanel.vue` (`trackPropagation`, `mutateGroupEntry`, `runGroupMutation`, `retryPropagation`), `budget-allowlist-groups.ts` (`startPropagation`, `propagateAllowlistGroup`, mutation/retry handlers), `control-api.ts` (`wait: true`), `allowlist-groups.test.ts`, `api-route-parity.ts`, `server.ts` route registration, diff for new bare `node`/`npm`/`npx` (none).

## Edge cases
In-memory propagation state is lost on server restart (poll returns null). `propagate: false` still returns synchronous full results.

## Suggestions
Handoff PNG shows Budget Controls with `budget:paused` fixture and highlighted **+ Add to allowlist**; zero console errors recorded. Engineer timings live in round-1 report; tests assert sub-1s add with faked SSH. Task-file-only merge conflict is expected for close-out.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-10T14:44:18.338Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

