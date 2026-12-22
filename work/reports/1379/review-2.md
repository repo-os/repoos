---
task: "1379"
pass: 2
at: "2026-12-21T20:19:13.059Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/hub-android-polish-clearer-tailnet-messa
state: ok
tree_identity: "47c271e9a:"
---
## Verdict
needs some work — TLS certificate failures are still misclassified (and offered Save anyway), a stale Save anyway race remains, and fresh emulator evidence for the changed screens is missing.

## Relevance
still relevant — the tailnet wording, first-run dead end, ambiguous placeholders and Settings history line are still present on main.

## Evidence
No handoff captures exist for this UI change (`shots: skipped`). The round-2 report states the APK was not rebuilt/installed or inspected after the round-one fixes; the earlier emulator check covered only the empty state and Settings, leaving discovery messages, Add server failure/Save anyway, disabled Find and the theme swatches/switch unchecked. Source commit matches the reviewed tree. Not `EVIDENCE-GAP-ONLY` because code defects also block.

## Bugs
- **Class: reachability failure classification** — `mobile/src/reachability.ts` identifies certificate/TLS failures only by regex on `err.message`. The app uses browser `fetch` (`CapacitorHttp.enabled: false`) in the WebView, where TLS errors reject with generic `TypeError: Failed to fetch`; the certificate branch is unreachable in production, so real certificate failures show the generic network copy and offer Save anyway. The test injects a synthetic message production never sees. Other branches (URL parse, HTTP status, non-RepoOS body, AbortError timeout) use structured fields and are sound.
- **Class: stale Save anyway override** — `mobile/src/App.vue` leaves the URL input editable while `formBusy` is true. `@update:url` clears `saveAnywayAvailable`, but an in-flight `submitAdd` failure for the old URL sets it back to `true` after the field changed, so the displayed error and Save anyway button refer to the old address and the override can apply to the new one. Disable inputs while busy or tie the result to the submitted URL.

No further findings of this class were found after grepping: all `validateServer` return branches, `addServer`/`submitAdd` callers, `saveAnywayAvailable` resets, `AddServerView` inputs, `tailnet.ts` messages and related tests.

## Edge cases
`fetchTailnetServers`'s early `!serverBase` return still lacks the server name and a next step, reachable only if persisted preferences hold a non-HTTPS entry.

## Suggestions
Add a retry/abort or URL snapshot check for submit; capture the discovery, Save anyway and swatch screens on the emulator in light and dark.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

