---
task: "1385"
pass: 3
at: "2026-12-28T14:11:54.500Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/add-a-grok-build-driver-wake-target-for-
state: ok
tree_identity: "802f763eea:802f763eea"
---
## Verdict
`needs some work` — busy preflight waits for IDLE on ACTIVE coordinators; Grok key Clear disables other wake methods.

## Relevance
still relevant — adds the Grok Build Project cloud wake target on top of #1367; no duplicate or superseding work found.

## Evidence
Shot `Model providers with Grok Build driver wake row` (`/agents?tab=providers`, 1280x800) renders the Grok Build row correctly: "no live data", "Not set", masked input, Save key, hint, dashboard link; route matched, zero console errors. Capture tree `802f763eea` differs from reviewed HEAD `be1a41a647` only in `work/reports/1385/round-2.json` (also the report source tree), so evidence is current; docs-skip warning is non-blocking.

## Bugs
- **Class: busy preflight API status gating** — `src/server/driver-wake-grok-build.ts` `checkGrokBuildAgentIdle` treats every agent status except `IDLE`/`WAITING_FOR_BACKGROUND_WORK` as busy. Per the Cloud Agents API, `GET /v1/agents/{id}` returns only `ACTIVE`, `IDLE`, `ARCHIVED`; `WAITING_FOR_BACKGROUND_WORK` is a run status, and `ACTIVE` covers running/waiting-on-background work. After `409 agent_busy`, the queue polls an `ACTIVE` coordinator every 30s forever and never steers, defeating the steer-by-default rationale. Accept `ACTIVE` and `IDLE` as steerable; only `ARCHIVED` is permanent.
- **Class: credential-removal lifecycle not scoped to wake target** — `src/server/routes/model-providers.ts` clearing the Grok key calls `disableDriverWake`, and `src/server/driver-wake.ts` `disable()`/`deliveryDisabled` gate every wake method. With a `command:`, `codex-thread:` or `claude-rc:` wake registered, clearing the unused Grok key permanently disables wake delivery and raises `grokBuildDriverWake` attention, while `driverRegistrationView`/no-listener still report the wake active. Scope disable and the gate to `grok-build:` wakes only.

No further findings of this class were found after grepping: `driver-wake.ts`, `driver-wake-grok-build.ts`, `driver-no-listener.ts`, `routes/driver.ts`, `routes/model-providers.ts`, `commands/driver.ts`, `config.ts`, `agents.ts` child env, `spend.ts`, `ModelProvidersPanel.vue`, docs and tests.

## Edge cases
- Engineering report source `802f763eea` matches HEAD `be1a41a647` apart from report bookkeeping.
- Pass-1/2 findings verified fixed (coordinator fallback, explicit busy kind, stale-poll reschedule, 4xx message, key-Clear attention, waiting status).
- Tests stub `fetch` rather than the spec's fake HTTP server; no direct test covers scrubbing the key from engineer/check/`command:` child env; `src/commands/init.ts` `.env.example` omits the new key.
- A grok wake whose key is removed by editing `.env` directly still reports `wakeActive` until a delivery fails.

## Suggestions
- Add tests pinning `ACTIVE`/`IDLE`/`ARCHIVED` agent statuses and a non-Grok wake surviving Grok key Clear.
- Add `REPOOS_GROK_BUILD_API_KEY` to init's `.env.example`.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-28T14:06:44.903Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

