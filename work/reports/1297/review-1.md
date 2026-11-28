---
task: "1297"
pass: 1
at: "2026-11-28T05:45:00.790Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/hub-tailnet-search-show-saved-results-at
state: ok
tree_identity: "098db21ae:"
---
## Verdict

`needs some work` — Hub default fetch timeout is 8s while legacy servers can still hold the JSON response for far longer than that.

## Relevance

`still relevant` — Progressive tailnet discovery directly addresses the reported slow search UX and nothing else on main replaces it.

## Evidence

None

## Bugs

- **Class: client timeout / legacy server compatibility** — `mobile/src/tailnet.ts` always calls `?stream=1` but defaults `timeoutMs` to `8_000` (was `30_000`). Pre-stream servers ignore `stream` and buffer the full `collectTailnetServers` pass (still up to ~25s on deployed builds). The Hub aborts before JSON arrives even though instant mocks in `mobile-tailnet-discovery.test.ts` hide this, breaking the spec’s “new Hub / older server” criterion whenever a silent peer stretches the pass past eight seconds.

No further findings of this class were found after grepping: `mobile/src/tailnet.ts`, `mobile/src/app-state.ts`, `src/server/routes/servers.ts`, `src/core/tailnet-servers.ts`, `src/ui-app/tests/mobile-tailnet-discovery.test.ts`.

## Edge cases

- No fake-clock tests for the &lt;2s fast-peer / ~5s silent-peer acceptance bars; only timeout constant updates in CLI/route tests.
- No server test that `?stream=1` emits incremental `peer` SSE before `done`.
- Malformed SSE `data:` lines can throw from bare `JSON.parse` in `mobile/src/tailnet.ts` (caught as generic error).
- Stream path: `servers.ts` ends the body on collector throw with no `done` event; client may keep stale partial rows.

## Suggestions

- Keep a longer deadline (or a separate cap) for the non–`text/event-stream` JSON fallback; keep 8s for SSE.
- Add controlled-clock tests for `onPeerResult` timing and a route SSE batching test.
- Physical Hub QA on device remains human-gated per spec; `shots: skipped` is appropriate.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

