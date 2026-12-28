---
task: "1385"
pass: 1
at: "2026-12-28T12:57:18.860Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/add-a-grok-build-driver-wake-target-for-
state: ok
tree_identity: "393ba4a7f4:e6550e9a49"
---
## Verdict
`needs some work` — Grok busy-retry rescheduling and error classification/conflation bugs found; core path works.

## Relevance
still relevant — builds on #1367 and adds the only cloud-project wake target; no superseding work in the diff or docs.

## Evidence
Shot `Model providers with Grok Build driver wake row` (`/agents?tab=providers`) renders correctly: Grok Build row with “no live data”, “Not set”, masked input, save button and hint; route matched and zero console errors. Captured tree `e6550e9a49` differs from HEAD `393ba4a7f4` only in task/report bookkeeping, so evidence is current; skipped docs shot is fine.

## Bugs
- **Class: timer rescheduling after stale in-flight work** — `src/server/driver-wake.ts` `deliver()`: after the busy poll, if `generation` changed or the wake method changed, the batch is re-added to `lines` and the method returns without `scheduleRetry(0)`. That branch handles it, but this one does not. `reconcile(true)` ran while the batch was in flight (`lines` empty), so it scheduled nothing; with `getDriverItems` absent or producing no new lines (and the poll resolving after refresh), the retained batch can sit unsent indefinitely. Schedule a retry in this branch.
- **Class: error classification by magic retry delay** — `src/server/driver-wake.ts` treats any `GrokBuildDeliveryError` with `retryAfterMs === 30_000` as `agent_busy` (`busyGrokAgentId = id`). A 429 with `Retry-After: 30` is common and gets switched into the busy preflight, polling `GET /v1/agents/<id>` and refusing to steer until `IDLE`, defeating steering instead of retrying after 30s. Carry an explicit busy flag/error kind and branch on that.
- **Class: wrong fallback handling** — `src/server/driver-wake-grok-build.ts` `resolveGrokBuildAgentId`: `GET /v1/projects/<id>` returning 200 without `coordinatorAgentId` (documented for a joined Project whose coordinator is archived/stopped) falls back to `suppliedId`, registering the Project id/owner’s coordinator instead of failing with an actionable “coordinator archived/stopped” error.
- **Class: contradictory error classification** — `src/server/driver-wake-grok-build.ts` `classify()` fallback: unlisted 4xx codes (e.g. 409 with unknown code, 422) produce a non-retryable error whose text says “RepoOS will retry”; the queue then permanently disables delivery with that misleading message and no fix guidance. Make the message match retryability and name a fix.

No further findings of this class were found after grepping: `sendDriverWake` callers (`driver-wake.ts` queue, `routes/driver.ts`), `sendGrokBuildWake`/`checkGrokBuildAgentIdle`/`resolveGrokBuildAgentId`/`classify`, `driverRegistrationView`/`reconcileNoDriverListening`, `setModelProviderKey`/`getModelProviders`/`getModelProviderUsage`, `loadDotEnv`/`setDotEnvSecret`/`readDotEnvSecret`, agent/check/`command:` child-env paths, CLI help, docs and tests.

## Edge cases
No bare `node`/`npm`/`npx` invocations added. `getModelProviderUsage` has no `hasUsageApi` guard server-side (returns “Unknown model provider” if called directly); key removal via Clear leaves a registered grok wake “active” until the next delivery fails. Tests stub `fetch` rather than use a fake HTTP server as the acceptance wording requests; 429 `Retry-After` as HTTP-date and the 30s-429 conflation are untested.

## Suggestions
Add the `grok-build:bc-<uuid>` syntax to `repoos driver --help`, and an explicit busy error kind so the 409 busy path cannot collide with 429.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-28T12:52:27.392Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

