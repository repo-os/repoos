---
id: summary
title: summary
type: feature
status: inbox
priority: p2
area: general
assigned_to: ai
created_by: ""
branch: ""
---
## TL;DR

The macOS RepoOS Hub can now import RepoOS projects registered on other machines in the signed-in Tailscale tailnet, not just servers listening on the local Mac. The Add server sheet asks one already-saved server for `GET /api/servers/tailnet` (the same endpoint Android uses), lists peer projects with name, host and URL, marks saved and stopped entries, groups unreachable peers separately, and adds only the rows the user picks through the existing reachability check. The shared collector was extended so cleanly stopped installed services still appear as registered-but-not-running. Review passed on the first recorded pass (`good to go`), and close-out released successfully as commit `eca774b6049e1acd11862297a1c22d2804f61f2e`. Known limitation: path-prefixed Tailscale Serve URLs are shown but cannot be added, because the Hub's server model is origin-only.

## Outcome

Shipped in `macos/RepoOSHub` and the shared tailnet discovery path:

- `ServerEditorSheet.swift` gains a tailnet section alongside the existing local discovery list and manual URL entry. It calls the saved server's authenticated tailnet endpoint using cookies from that server's isolated WebKit store, blocks redirects, and renders results without saving anything automatically.
- Rows carry project name, host and an HTTPS URL the WebView can open. Rows already in the Hub registry are marked saved and are not added twice; registered-but-not-listening projects are marked as not running; peer failures are grouped separately with the reason shared discovery returns rather than shown as fake projects.
- The shared collector (`src/core/tailnet-servers.ts`, plus `src/server/routes/servers.ts` and `src/commands/servers.ts`) now supplements process registrations with the machine's installed service registry, deduplicates by repository root, respects the project's tailnet discovery opt-out, and includes service records in both the peer listener and the CLI JSON fallback. Existing HTTPS Serve mappings are used when present; no URL is invented.
- Tests: fake-payload tests in `macos/RepoOSHubTests` cover saved-origin de-dupe, duplicate results, stopped records, empty and error cases; server/ui-app tests cover service deduplication, opt-out and HTTPS enrichment. No live tailnet, device or account was used.
- Docs: `user-docs/macos-hub.md` now mentions the tailnet import and that the Mac asks a trusted server rather than scanning.
- The app does not shell out to `tailscale`, does not SSH, and does not scan the LAN.

Deliberately out of scope, documented rather than hidden: a Serve URL containing a path is rejected by the existing Hub origin normalizer and is labelled unsupported; a service with no published HTTPS mapping cannot be selected; a stopped service must be started before the normal reachability check can save it.

Final verdict: review pass 1 `good to go` (state `ok`), close-out gate completed and release succeeded.

## Process stats

- **Engineering rounds recorded:** 1 (Round 1, 2026-11-30T21:35:44.233Z, codex / `gpt-6.1-terra`). The activity log additionally shows seven engineer turns that ended without a handoff before that round.
- **Review rounds recorded:** 1 (Pass 1, 2026-11-30T21:38:02.295Z, cursor / `composer-2.5`, verdict `good to go`).
- **Wall clock, created to done:** 2026-11-30T19:38:14Z → 2026-12-01T00:27:01Z = 4h 48m 47s.
- **Close-out gate:** 1209s (completed 2026-12-01T00:25:16Z).
- **Agents and models by role:**
- Engineer: `gpt-6.1-terra` (codex). Two engineer session rows are recorded with the same start (2026-11-30T19:52:21.014Z) but different elapsed times (1699s and 3235s); whether these are separate sessions or duplicate accounting is not recorded.
- Reviewer: `composer-2.5` (cursor), 129s.
- Routing: Model router (jev), model `unknown`, 0s.
- PM: `grok-4.7-low`, 193s, finished; and `opencode-go/deepseek-v4.1-flash`, 180s, errored (timed out after 180s).
- **Restarts/swaps:** 3 watchdog auto-resumes (1/3, 2/3, 3/3), 1 CTO `restart-stalled-agent (fresh)`, 1 CTO nudge (held while the handoff gate ran), plus PM CLI and model overrides.
- **Tokens:** 44,182,797 and 51,320,041 recorded on the two engineer session rows. A combined total is not recorded.
- **Cost:** not recorded for any role.
- **Shots:** skipped — "Docs site skipped: no docs shot declared".

## What went wrong

- **PM run timed out.** The first freeform PM run failed at 2026-11-30T19:41:17Z because the opencode agent timed out after 180s, leaving the task in `needs_input`. It was resolved with PM CLI and model overrides, a body rewrite over several edits (Problem, Desired UX, Acceptance criteria, Notes for AI), and a move back to `ready` at 19:51:46Z.
- **Seven clean exits without a handoff.** Engineer turns at 20:05:15Z, 20:23:46Z, 20:37:16Z, 20:42:45Z, 20:49:10Z, 20:55:22Z and 21:14:11Z each ended with exit code 0 and no review request. The same blocker was re-reported each time: path-prefixed Tailscale Serve URLs are unsupported by the Hub's origin-only model, and some stopped/deployment cases cannot pass the reachability check.
- **Recovery was escalation, not the run itself.** The watchdog auto-resumed the engineer three times (20:47:51Z, 20:54:21Z, 21:19:24Z), and the CTO performed `restart-stalled-agent (fresh)` at 21:00:39Z. Handoff finally landed at 21:35:45Z, with a CTO nudge at 21:35:30Z holding while the gate ran.
- **Review edge cases (not failures):** the Mac always queries `appState.entries.first` rather than the sidebar-selected server (Android uses `selected ?? first`); when `tailscaleUnavailable` is set but peer rows still return via the configured-hosts fallback, the sheet shows a generic caption and ignores `discoverySource`; plain JSON with a 30s timeout can feel slow next to Android's `?stream=1`; path-prefixed Serve URLs stay visible but `supported: false`.
- **Slow close-out.** The gate took 1209s, and the task only reached `done` at 00:27:01Z, roughly three hours after review passed.

## Learnings

- **Process registrations and installed-service registrations have different lifetimes.** A clean shutdown removes the former while leaving the latter, so reporting stopped projects requires reading both. This belongs in the shared discovery documentation/`docs/` alongside `src/core/tailnet-servers.ts`, not only in a task report.
- **A peer failure is a machine-level result, not a project.** Discovery must model "this peer could not be checked" separately from "this project is registered", which is why the #1153 failure shape is grouped rather than rendered as a fake row.
- **Discovery does not prove reachability.** An advertised URL still has to go through the existing add-time check; the import flow must not imply a server is live just because it is registered.
- **The Hub's origin-only model is a real architectural constraint.** Supporting path-prefixed Serve URLs needs a broader base-path contract across the web app and health check. That is an ADR-shaped decision, not a sheet tweak.
- **A known, documented limitation is a valid handoff.** The seven no-handoff turns show the cost of looping on an out-of-scope gap instead of handing off with the limitation stated. Worth reinforcing in `docs/agent-workflow-rules.md`.
- **Client parity drift is easy.** Android prefers the selected server and explains the configured-hosts fallback; the Mac does neither. Worth checking both clients when the shared endpoint changes.

## Follow-ups

None recorded — Linked tasks: none. The reviewer's suggestions (parse `discoverySource` and mirror Android's fallback copy, prefer the selected server or add a picker, optional visual spot-check of the tailnet sheet) and the path-prefixed Serve URL limitation were not filed as tasks.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
