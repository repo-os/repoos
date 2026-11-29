---
id: "1300"
title: Help and docs must not imply repoos serve always uses port 7171
type: bug
status: done
priority: p3
area: [cli, docs, web]
merged_commit: a98416b97761570550ba619fd3336cb9b9195b02
assigned_to: ai
created_by: t@t
branch: feat/help-and-docs-must-not-imply-repoos-serv
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-11-28T17:34:07Z"
updated_at: "2026-11-29T07:53:27Z"
last_close_out_gate_ms: 140804
last_close_out_gate_at: "2026-11-28T22:34:14.027Z"
review_passes: 1
last_check_failure: "repoos check at 2026-11-28T18:26:14.575Z: repoos check failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:41933/work) (http://127.0.0.1:41933/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:41933/work) (http://127.0.0.1:41933/work)"
dev_error_count: 1
---
## Problem

`repoos help` shows `repoos serve  # live API + SSE at http://127.0.0.1:7171`. In another project (`pn`, v0.5.95) `repoos serve` listens on 7845.

Actual behaviour (`resolveServePort` in `src/core/config.ts`): `--port` wins, then `servePort` in `repoos.toml`, else a port derived from the repo path, the same on every run, in 7200-7999. It is not random. Only the RepoOS repo itself pins 7171.

## Wanted

No user-facing help, doc or UI default presents 7171 as the port every project uses. Where it helps, say that each project gets its own stable port, which `repoos serve` prints at startup.

Known places (re-run the search; this list may be incomplete):

- `src/cli/help.ts` — the `repoos serve` example.
- `README.md` — the `repoos serve` snippet and "The web UI" section.
- `user-docs/configuration.md` — `servePort = 7171` in both examples reads like the default.
- `user-docs/macos-hub.md` — `localhost:7171` examples; label them as examples.
- `macos/README.md` and the `macos/RepoOSHub/ServerEditorSheet.swift` placeholder.
- `src/ui-app/src/components/TunnelDrawer.vue` — hard-coded `"7171"` fallback and placeholder.
- `src/ui-app/src/views/SettingsView.vue` — requests `/api/tunnel/readiness?port=7171`, which checks the wrong port in other projects.

## Acceptance criteria

- Every hit for `7171` in help text, `README.md`, `user-docs/` and UI source is either removed, replaced, or clearly an example or specific to the RepoOS repo.
- Tunnel readiness and the tunnel form use the project's real serve port; no 7171 fallback in the web UI. A test covers this.
- No change to how the port is chosen, and no new UI.

## Out of scope

- `justfile`, `vite.config.ts`, tests, historical reports and `repoos.toml`, which refer to this repo's own pinned port.

## Notes for AI

- Start with `git grep -n 7171 -- . ':!work' ':!inputs'`.
- `GET /api/tunnel/readiness` already returns `serveDefaultPort`.
- Do not change `repoos.toml`.

## Desired UX
Someone reading `repoos help` or the docs in any project understands that `repoos serve` prints that project's own address, and does not expect port 7171. The tunnel form and status check use that port. Layout and controls stay as they are.

## Shots
```json
[
{
"label": "Tunnel form shows the project serve port",
"target": "default",
"route": "/settings",
"highlight": "input[placeholder=\"Project serve port\"]",
"steps": [
{
"click": "#setting-tunnelEnabled button"
}
]
}
]
```

## Activity

- 2026-11-28T17:34:07Z · created · t@t
- 2026-11-28T17:34:08Z · needs_input
- 2026-11-28T17:34:12Z · body: Desired UX (added)
- 2026-11-28T17:34:12Z · needs_input
- 2026-11-28T17:34:14Z · cli_override, model_override
- 2026-11-28T17:34:16Z · status inbox→ready
- 2026-11-28T17:34:18Z · status ready→active, branch
- 2026-11-28T17:44:08Z · body
- 2026-11-28T17:52:37Z · body
- 2026-11-28T18:25:22Z · CTO nudge: held — handoff gate is running
- 2026-11-28T18:26:11Z · note: ui verification failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:41933/work) (http://127.0.0.1:41933/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:41933/work) (http://127.0.0.1:41933/work)
- 2026-11-28T18:26:11Z · message_queued at 2026-11-28T18:26:11.464Z
- 2026-11-28T18:26:14Z · message_delivered: 1 message(s)
- 2026-11-28T18:36:29Z · body
- 2026-11-28T18:53:30Z · message_queued at 2026-11-28T18:53:30.866Z
- 2026-11-28T18:53:31Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-11-28T19:11:14Z · queued message undelivered for 18m and the engineer produced no output — ending the turn so it is delivered
- 2026-11-28T19:11:15Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The rerun remains green so far; the added shot declaration only changes task capture metadata, while the code tree is unchanged from the prior successful scoped run. The remote validator is continuing through its test suite. · stderr: 2026-11-28T18:30:48.253801Z ERROR codex_models_manager::manager: failed to refresh available models: Connection failed: error sending request 2026-11-28T18:31:38.178604Z ERROR codex_api::endpoint::responses_websocket: failed to connect to websocket: IO error: failed to lookup address information: nodename nor servname…
- 2026-11-28T19:11:16Z · message_delivered: 1 message(s)
- 2026-11-28T19:27:55Z · message_queued at 2026-11-28T19:27:55.353Z
- 2026-11-28T19:27:55Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-11-28T19:43:31Z · CTO nudge: held — an undelivered message is already queued
- 2026-11-28T19:59:52Z · agent exited with an error (codex) · Codex exited with an error. Open Raw CLI error for details. (CLI: 2026-11-28T19:27:58.983630Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when Client(HttpRequest(HttpRequest("http/request failed: error sending request for url (https://chatgpt.com/backend-api/ps/mcp)"))))
- 2026-11-28T19:59:52Z · engineer crash recovery: resuming codex + gpt-6-luna (1/3 crashes in 30m) · Codex exited with an error. Open Raw CLI error for details. (CLI: 2026-11-28T19:27:58.983630Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when Client(HttpRequest(HttpRequest("http/request failed: erro…
- 2026-11-28T20:16:26Z · watchdog: restarting engineer because a queued message waited 48m with no live process
- 2026-11-28T20:16:30Z · watchdog: active-without-engineer recovery failed — task is already running or finalizing
- 2026-11-28T20:43:06Z · needs_input
- 2026-11-28T20:43:08Z · message_overdue: still queued after 60m without being delivered
- 2026-11-28T20:48:18Z · watchdog: check wait escalated · waiting: CPU idle is 0% (below 5%) — holding new work until the machine has idle CPU; system load is high (4.6× per CPU, limit 3×) — waiting for headroom before starting more work; wait exceeds the handoff deadline for 32m · next step: investigate the abnormal wait; the flag clears when the check starts
- 2026-11-28T21:45:54Z · needs_input
- 2026-11-28T21:45:54Z · message_delivered: 1 message(s)
- 2026-11-28T21:47:22Z · body
- 2026-11-28T22:09:07Z · body
- 2026-11-28T22:17:08Z · body
- 2026-11-28T22:21:01Z · CTO nudge: held — handoff gate is running
- 2026-11-28T22:22:48Z · note: ui verification passed: 1 of 1 shot captured with clean console (1 shot warning)
- 2026-11-28T22:22:49Z · status active→review
- 2026-11-28T22:22:49Z · message_queued at 2026-11-28T22:22:49.601Z
- 2026-11-28T22:23:29Z · note: review pass 1: good to go
- 2026-11-28T22:31:41Z · close-out gate completed in 97s
- 2026-11-28T22:34:14Z · close-out gate completed in 141s
- 2026-11-28T22:34:30Z · status done→done, release:success
- 2026-11-29T07:53:27Z · message_dropped: 1 queued message(s) discarded — task is done
