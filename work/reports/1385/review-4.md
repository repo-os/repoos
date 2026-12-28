---
task: "1385"
pass: 4
at: "2026-12-28T16:01:58.246Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/add-a-grok-build-driver-wake-target-for-
state: ok
tree_identity: "0e033f996c:0e033f996c"
---
## Verdict
`needs some work` — `reconcile(true)` leaves the delivery gate stuck on when a disabled Grok wake is replaced by a non-Grok wake.

## Relevance
`still relevant` — adds the Grok Build Project cloud wake target on top of #1367; no duplicate or superseding work found on `main`.

## Evidence
The handoff capture (`Model providers with Grok Build driver wake row`, `/agents?tab=providers`, source tree `0e033f996c`) renders the Grok Build row correctly: “no live data”, “Not set”, masked input, Save key, hint, dashboard link. Route matched, zero console errors; the only commits since are report bookkeeping, so evidence is current. Docs-skip warning is non-blocking.

## Bugs
- **Class: credential-removal lifecycle not scoped to wake target** — `src/server/driver-wake.ts` `reconcile(true)`: when a Grok failure marker exists (`readGrokBuildWakeFailure` non-null) and the current wake is then non-Grok (e.g. Grok key was cleared while a `grok-build:` wake was registered, then the user registers `command:`, `codex-thread:` or `claude-rc:`), the `else` branch only calls `this.onDeliveryError?.(null)` and never resets `this.deliveryDisabled`. `deliver()` then hits `if (this.deliveryDisabled) return;` and schedules nothing, so the new non-Grok wake silently never delivers (attention cleared, events queue, batch timer fires once and drops) until server restart. The pass-3 test starts from `command:test` with no marker, so it misses this transition. Clear the in-memory gate (keeping the marker) and reschedule when the current wake is non-Grok.
No further findings of this class were found after grepping: `reconcile(false)` asymmetry, `setDisabled`, constructor, `disable()`, `deliver()` success/error branches, `routes/driver.ts` reconcile calls, `routes/model-providers.ts` clear/replace, `driver-no-listener.ts`, `getDriverBrief`, `driver-wake-grok-build.ts`, and tests.

## Edge cases
Pass-1/2/3 findings verified fixed: `ACTIVE`/`IDLE` steerable, route-scoped key Clear, explicit busy kind, coordinator fallback, 4xx message, stale-poll reschedule. Tests stub `fetch` rather than the spec's fake HTTP server. Editing `.env` directly does not refresh the failure marker until a delivery fails. Non-Grok→Grok transitions and `reconcile(false)` paths were checked.

## Suggestions
Add a queue test that clears the Grok key on a `grok-build:` wake, registers `command:test`, calls `reconcile(true)`, and asserts the command wake still delivers.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-28T15:58:40.674Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

