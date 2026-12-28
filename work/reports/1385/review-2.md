---
task: "1385"
pass: 2
at: "2026-12-28T13:33:40.090Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/add-a-grok-build-driver-wake-target-for-
state: ok
tree_identity: "d1af9d74be:d1af9d74be"
---
## Verdict
`needs some work` — key Clear clears failure attention and reports a keyless wake as listening; busy preflight blocks WAITING_FOR_BACKGROUND_WORK.

## Relevance
`still relevant` — builds on #1367 and adds the cloud Project wake target; no duplicate work found in `work/`.

## Evidence
Shot `Model providers with Grok Build driver wake row` (`/agents?tab=providers`, 1280x800) renders the Grok Build row correctly: “no live data”, “Not set”, masked input, Save key, hint; route matched, zero console errors. The capture tree `e6550e9a49` is STALE versus reviewed HEAD `d1af9d74be` — re-capture on the final tree (the Vue component itself is unchanged since `e6550e9a49`). Docs-skipped warning is non-blocking.

## Bugs
- **Class: key lifecycle (clear vs replace)** — `src/server/routes/model-providers.ts` calls `reconcileDriverWake(true)` for every grok-build key POST, including an empty `key` from UI Clear; `reconcile(true)` then runs `setDisabled(null)`, clearing the durable disabled marker and `grokBuildDriverWake` attention, while `driverRegistrationView`/brief report the keyless grok wake as active/listening until a later delivery happens to fail. Only a non-empty replacement or registration should resume; clearing while a grok wake is registered should disable it and raise the missing-key attention.
- **Class: busy preflight status gating** — `src/server/driver-wake-grok-build.ts` `checkGrokBuildAgentIdle` accepts only `IDLE`. A coordinator in `WAITING_FOR_BACKGROUND_WORK` — the long-lived state the spec names as the reason steering must not wait for idle — is polled every 30s forever after an `agent_busy` instead of steering. Treat the documented steerable state (at least `IDLE` and `WAITING_FOR_BACKGROUND_WORK`) as ready to post, reserving busy retry for running states.

No further findings of this class were found after grepping: `driver-wake.ts`, `driver-no-listener.ts`, `routes/driver.ts`, `routes/model-providers.ts`, `driver-wake-grok-build.ts`, `commands/driver.ts`, `cli/help.ts`, `core/config.ts`, `spend.ts`, `ModelProvidersPanel.vue`, `agents.ts` child env, docs and tests.

## Edge cases
Engineering report is STALE (`e6550e9a49` vs HEAD `d1af9d74be`); no current-round report. Prior pass-1 findings (stale-poll reschedule, explicit busy kind, missing coordinator fallback, 4xx message) are fixed. `src/commands/init.ts` `.env.example` omits the new key. Tests stub `fetch` rather than using a fake HTTP server as the spec wording requests. A `reconcile(true)` during an in-flight successful send can leave new lines waiting the full minimum interval.

## Suggestions
Re-capture the shot on the final tree; add the key to `init.ts` `.env.example`; cover key Clear and `WAITING_FOR_BACKGROUND_WORK` in tests.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-28T13:30:03.789Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

