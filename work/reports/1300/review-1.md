---
task: "1300"
pass: 1
at: "2026-11-28T22:23:29.210Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/help-and-docs-must-not-imply-repoos-serv
state: ok
tree_identity: "c275cec4f:2fae46493e"
---
## Verdict
`good to go` — Docs, CLI help, and UI use project-resolved ports; scoped `7171` is example-only; tests and handoff capture align.

## Relevance
`still relevant` — Prior help text and UI still implied a universal 7171; this branch fixes misleading copy without changing port selection.

## Evidence
None

Handoff capture: Settings → tunnel assistant open; placeholder **Project serve port**; local port **7171** with help text citing resolved `serveDefaultPort` — correct for this repo’s pinned `servePort`. Route matched `/settings`; zero console errors; tree `2fae464` vs bookkeeping-only delta to `c275cec`.

## Bugs
None found

No further findings of this class were found after grepping: `src/cli/help.ts`, `README.md`, `user-docs/configuration.md`, `user-docs/macos-hub.md`, `macos/README.md`, `ServerEditorSheet.swift`, `src/server/server.ts`, `src/server/routes/info.ts`, `TunnelDrawer.vue`, `SettingsView.vue`, `tunnel-assistant.test.ts`, `tunnel-drawer-port.test.ts`, `src/ui-app/src/**` for `7171`; branch diff for bare `node`/`npm`/`npx`.

## Edge cases
If `/api/tunnel/readiness` fails on drawer open, the port field stays empty (7171 client fallback removed) — acceptable vs a wrong default. Explicit `?port=` still validates and drives `portListening` on the server.

## Suggestions
None

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-11-28T22:22:27.484Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

