---
task: "1304"
pass: 1
at: "2026-11-30T21:38:02.295Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/macos-hub-show-registered-repoos-project
state: ok
tree_identity: "4cde1f7e0:"
---
## Verdict
`good to go` — macOS tailnet discovery matches the spec: trusted-server API, shared collector updates, tests, and docs.

## Relevance
`still relevant` — Android already had this path; the Mac Add server sheet was still local-only.

## Evidence
None

## Bugs
None found

No further findings of this class were found after grepping: `macos/RepoOSHub/LocalServerDiscovery.swift`, `ServerEditorSheet.swift`, `macos/RepoOSHubTests/LocalServerDiscoveryTests.swift`, `src/core/tailnet-servers.ts`, `src/server/routes/servers.ts`, `src/commands/servers.ts`, `mobile/src/tailnet.ts`, `mobile/src/app-state.ts`, tailnet test files, and the branch diff for bare `node`/`npm`/`npx`.

## Edge cases
- Tailnet discovery always uses `appState.entries.first`, not the sidebar-selected server (Android uses `selected ?? first`).
- When the API sets `tailscaleUnavailable` but still returns peer rows (configured-hosts fallback), the sheet shows a generic unavailable caption and ignores `discoverySource` (Android explains the fallback).
- Plain JSON with a 30s timeout can feel slow versus Android’s `?stream=1`; manual URL add still works on failure.
- Path-prefixed Serve URLs stay visible but `supported: false`, consistent with Hub’s origin-only model.

## Suggestions
- Parse `discoverySource` and mirror Android’s fallback copy when `tailscaleUnavailable` is true.
- Prefer the selected server (or a picker) when several origins are saved.
- No `repoos shot` captures; spot-check Add server tailnet UI on a signed-in Hub build if you want visual sign-off. Close-out’s task-file merge conflict is bookkeeping only.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

