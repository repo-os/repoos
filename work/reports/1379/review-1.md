---
task: "1379"
pass: 1
at: "2026-12-21T19:23:20.329Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/hub-android-polish-clearer-tailnet-messa
state: ok
tree_identity: "8a9c54eeb:"
---
## Verdict
needs some work — first-run Find dead end remains, Save anyway bypasses validation, and tailnet copy is duplicated/incomplete.

## Relevance
still relevant — the first-run dead end, fault-like tailnet wording, and plain Settings picker are all still present on main.

## Evidence
No handoff captures exist for this UI change. The engineering report records only a vague emulator check of the empty state and Settings in light/dark; it does not cover the discovery screen, Add server failure/Save anyway states, or swatch states in both themes. Not `EVIDENCE-GAP-ONLY` because code defects also block. The report's source commit (47fb6cb) matches the implementation tree; HEAD differs only in task/report bookkeeping.

## Bugs
- **Class: disabled-action guard incomplete** — `mobile/src/components/AddServerView.vue` still renders an enabled `hub-find-tailnet` button in add mode, with no saved-server guard passed from `App.vue` and no guard in `startDiscovery()`. First run → Add server → Find servers on my tailnet still reaches the discovery dead end ("Save a server first…" with a blank trusted server). Only the picker's empty state got the disabled Find button.
- **Class: reachability-bypass leak** — `mobile/src/app-state.ts` `addServer(saveAnyway=true)` skips every `!reach.ok` failure, including non-RepoOS responses and HTTP errors. `mobile/src/App.vue` never resets `saveAnywayAvailable` when the URL changes (`errorAfterServerUrlInput` clears only the display error), so after one timeout the Save anyway button persists and can save a newly typed non-RepoOS address without validation.
- **Class: failed-save classification incomplete** — `mobile/src/reachability.ts` sends certificate/TLS failures to the generic "Can't reach that server" catch with no certificate reason, and reports a temporarily offline reverse proxy's 502/503 as "isn't a RepoOS server" with no Save anyway option.
- **Class: duplicated server label** — `mobile/src/app-state.ts` `discoverTailnet` prefixes `${trusted.name}: ` onto `tailnet.ts` messages that already start with `${label}` (disabled/tailscale-unavailable/timeout), producing "Home: Home can’t use Tailscale discovery…".
- **Class: incomplete tailnet copy migration** — `mobile/src/components/TailnetDiscoveryView.vue` still has the spec-named fallback "No RepoOS servers answered from this server's tailnet." (and a test still asserts it). `mobile/src/tailnet.ts` 401/403, non-OK status, SSE fallback, and disabled-server `body.reason` messages omit the server name or next step, and still say "add a server manually".
- **Class: touch-target token not applied** — `mobile/src/style.css` leaves `.settings-action` at 44px and `.switch` at 32px tall (Check now, lock toggle) despite the 48dp target requirement.

No further findings of this class were found after grepping: all `TailnetDiscoveryView.vue`/`tailnet.ts` messages, `AddServerView.vue`/`App.vue` callers of `submitAdd`/`startDiscovery`, `addServer`/`validateServer` callers, `style.css` button rules, and mobile server-list/tailnet/error tests.

## Edge cases
Save-anyway testing is absent; URL edits after failure are stale; 503 and TLS failures are covered above.

## Suggestions
Add tests for Save anyway, stale-state clearing, and Add server with no saved servers; remove the unused `discover` emit/listener on `ServerListView.vue`; capture discovery/add-error/swatches on the emulator in light and dark.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

