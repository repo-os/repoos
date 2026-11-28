---
task: "1297"
pass: 2
at: "2026-11-28T05:57:31.240Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/hub-tailnet-search-show-saved-results-at
state: ok
tree_identity: "d43532989:"
---
## Verdict

`good to go` — Round-1 legacy-timeout regression is fixed; streaming, compatibility, and acceptance tests match the spec.

## Relevance

`still relevant` — Progressive SSE discovery and shorter pass deadlines directly address the slow Hub tailnet search; nothing on main supersedes it.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `mobile/src/tailnet.ts`, `mobile/src/app-state.ts`, `mobile/src/components/TailnetDiscoveryView.vue`, `src/core/tailnet-servers.ts`, `src/server/routes/servers.ts`, `src/ui-app/tests/mobile-tailnet-discovery.test.ts`, `tailnet-servers.test.ts`, `tailnet-peer-discovery-route.test.ts`, `servers-command.test.ts`, `user-docs/android-hub.md`, bare `node`/`npm`/`npx` in the diff.

## Edge cases

- Pass-1 **legacy timeout** verified: 30s `legacyTimeoutMs` until non-SSE body; 8s cap only after SSE headers (`mobile-tailnet-discovery.test.ts` 20s legacy case).
- Controlled-clock collector test shows fast peer before 4.8s silent timeout; route test asserts `peer` before `done`.
- Repeat-search UX keeps `rows`/`results`/`selected` at refresh start; `onServers` replaces per-host batches; final `done` reconciles.
- `onServers` has no dedicated `app-state` test (covered indirectly via client SSE tests).
- `HTTP_DISCOVERY_TIMEOUT_MS` 1.8s may push very slow (1.8–2s) HTTP-only peers through SSH before rows appear; note in spec said cold answers can exceed 1s.
- Stream abort/error leaves partial rows with an error message (intentional).
- Landing checklist: only `work/1297-*.md` conflicts with main; close-out resolves from main. HEAD `ac9333f` is one bookkeeping commit after the engineering report’s `d435329`.

## Suggestions

- Physical Hub QA on device remains human-gated per spec.
- Optional: add an `app-state`/`discoverTailnet` test for sticky rows + selection during streaming.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

