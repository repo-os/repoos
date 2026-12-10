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

The landing page's "Built with RepoOS" section now has a menu entry. It sits after "Design" and before "Docs" in both the desktop header and the phone menu, and links to `#built-with-repoos`. Fitting the extra label forced the desktop header breakpoint from `lg` (1024px) to `xl` (1280px), so 1024–1279px now uses the phone menu. The handoff gate also gained a fix for webfont-offline console errors that had nothing to do with this task but blocked it twice. Final review verdict: `good to go` (pass 3, noted `EVIDENCE-GAP-ONLY`), close-out gate passed in 149s, merged as `dc2dbf6`.

## Outcome

Two changes shipped, plus one incidental gate fix.

**Navigation link.** `landing/src/App.vue` gained "Built with RepoOS" in both the desktop `.nav-link` list and the `#mobile-menu` list, using the existing `siteLink('/#built-with-repoos')` helper so the clients route points back to the landing hash the same way neighbouring links do. The phone entry reuses `@click="closeMenu"` rather than a new handler, so the sticky-header anchor offset (`scroll-padding-top: 82px`) and menu-closing behaviour come for free.

**Header fit.** Adding the label made the inline nav wrap at 1024px, crowding the brand. The fix moved all header-only responsive visibility classes and the `DESKTOP_NAV` JavaScript media query together from `lg` to `xl`, and added `white-space: nowrap` to `.nav-link`. Below 1280px the burger and phone menu take over; content grids below the header still use their original `lg` breakpoints. No other landing change was made.

**Incidental gate fix.** `src/core/page-browser-gate.ts` and `src/commands/ui-smoke.ts` now share `isBenignFailedResourceConsoleError`, which tolerates webfont preconnect/load failures when the headless browser has no network while still failing on non-font console errors (covered by `src/ui-app/tests/page-browser-gate.test.ts`).

Tests updated: `src/ui-app/tests/landing-clients.test.ts` (link order and hrefs in both menus, plus the desktop fit assertions).

The spec itself moved mid-flight: the original body put the link before "The problem", and Nick's 8 Dec edit to *Desired UX* and *Acceptance criteria* placed it after "Design" and before "Docs". Round 1's placement was correct for the spec it read; round 2 re-ordered it after the edit.

## Process stats

- **Wall clock, created → done:** 2026-12-07T19:58:36Z → 2026-12-08T13:16:27Z, **17h 17m 51s**.
- **Engineering rounds:** 2. Round 1 handed off 2026-12-07T20:13:58Z; round 2 landed at 2026-12-08T13:10:45Z.
- **Review passes:** 3, all verdict `good to go` — pass 1 at 2026-12-07T20:15:43Z, pass 2 at 2026-12-07T20:30:54Z, pass 3 at 2026-12-08T13:12:11Z.
- **Forced returns to `active`:** 3 recorded `review→active` events (2026-12-07T20:16:26Z and 2026-12-08T03:44:01Z note "moved from review to active so work can be committed and re-handoffed"; plus the 2026-12-08T03:44:01Z pair bundled with the body edit).
- **Agents and models by role:**
- Engineer: codex, `gpt-6-luna`.
- Reviewer: cursor, `composer-2.5` (all three passes).
- Routing: "Model router (jev)", model unknown.
- Debugger: `opencode-go/deepseek-v4.1-flash`, errored — timed out after 180s.
- **Restarts/swaps:** two watchdog restarts of the engineer (2026-12-08T07:06:07Z after 85m with no live process; 2026-12-08T07:12:17Z after an identical check failure with the branch tip unchanged). No engineer model swap.
- **Tokens:** 45,058,461 recorded on the single engineer session row. Reviewer sessions: one pass recorded 0 tokens; the other two are not recorded. Routing and debugger: not recorded. No aggregate token total is recorded.
- **Cost:** not recorded for any session.
- **Recorded session elapsed:** engineer 2256s on the one session row; reviewer 99s, 40s and 77s across the three passes; routing 0s; debugger 0s. These are per-session rows, not the task's total agent time.
- **Close-out:** gate completed in 149s, `release: success`, merged commit `dc2dbf6b1d11c3b43a4b6c505b3240aad68bd7fd`.

## What went wrong

**Handoff without a handoff request.** At 2026-12-08T03:57:40Z the engineer's turn exited cleanly (code 0) with `::repoos-handoff-ready::` in its final message but no review request registered. RepoOS recorded it as "turn ended without a handoff" and the handoff had to be re-requested via CLI at 03:57:42Z.

**The gate failed on a network outage, not on code.** The 2026-12-08T04:01:15Z handoff failed at `repoos check` in `ui-smoke` with 18 console errors, every one of them a `fonts.googleapis.com` / `fonts.gstatic.com` preconnect or stylesheet load reporting "The Internet connection appears to be offline." The landing page had not broken anything; the headless browser simply had no route to the network. This cost the most time in the whole task: the same failure recurred at the 07:12 restart ("identical check failure · branch tip unchanged"), and the durable fix — treating font-resource console failures as benign while still failing on anything else — only landed in round 2's diff (`page-browser-gate.ts`, `ui-smoke.ts`, plus tests).

**Codex itself broke twice.** At 2026-12-08T04:01:33Z the agent exited with an error: `rmcp::transport::worker: worker quit with fatal: Transport channel closed` while requesting `https://chatgpt.com/backend-api/ps/mcp`. Later the turn log shows `codex_models_manager::manager: failed to refresh available models: request timed out` twice, and the final session row closes with `Custom tool call output is missing for call id: call_c7aa…`. These were harness/transport failures on the agent's side, not task failures.

**The debugger never helped.** The debugger session started 2026-12-08T04:04:33Z and errored immediately — "the opencode agent timed out after 180s" — with 0s elapsed recorded. The font/console-error diagnosis therefore fell to the engineer's next turn.

**A five-hour stall on an undeliverable message.** A message was queued at 2026-12-08T07:28:03Z and stayed undelivered; three CTO nudges (08:28, 10:14, 12:38) were held because a message was already waiting. At 12:39:08Z RepoOS ended the turn specifically to deliver it, after 311m with no engineer output. A second, shorter repeat followed: queued 12:43:24Z, undelivered, turn ended at 12:46:40Z after 3m.

**Two review passes with unusable evidence.** Pass 2 was marked `good to go` but `STALE-EVIDENCE-ONLY`: the handoff PNG was captured on tree `2e1e12c`, before the `xl`/`nowrap` change, so it no longer described HEAD `3d473ba`. Pass 3 was `good to go` but `EVIDENCE-GAP-ONLY`: the declared shot highlighted `.site-nav` on `/`, yet the capture came back with a burger-only header, so the new label was not actually visible. Code was verified by inspection and by the engineer's own headless Playwright runs at 1024px and 1280px on both `/` and `/for-clients`; only the artifact was missing.

**Round 1 was reviewed against a superseded spec.** Pass 1 approved the link sitting before "The problem"; the body was edited hours later to place it after "Design". The re-order was picked up in round 2.

## Learnings

**A gate failure whose errors are all external resource loads is an environment problem.** Chasing it as a code bug burned hours here. `docs/debugging-check-failures.md` is the right home for a short "webfont/network console errors in `ui-smoke`" entry pointing at `isBenignFailedResourceConsoleError`, so the next engineer recognises it in one read instead of re-diagnosing.

**When a visibility breakpoint moves, its JavaScript twin must move with it.** `DESKTOP_NAV` and the header's Tailwind visibility classes encode the same breakpoint in two places; splitting them leaves menu state wrong during resize. Round 2's note is worth keeping near that code — ideally a comment beside `DESKTOP_NAV` in `landing/src/App.vue`.

**A declared shot has to show the thing under review.** Both late review passes approved code but flagged the artifact. A `highlight: ".site-nav"` shot at a viewport where the nav collapses to a burger proves nothing. Capturing at ≥1280px with the inline nav, or with the mobile menu open, would have closed the loop; this is a shot-selection lesson for `docs/agent-ui-and-preview-conventions.md`, not a code lesson.

**Task bodies are live documents.** The spec changed eight hours after round 1 and the round-1 work was silently aimed at the old ordering. Re-reading the task body at the start of every engineer turn is cheap insurance — consistent with the standing rule to re-read live task state before acting rather than trusting a previous turn's summary.

**One long-running session row is not a timeline.** The single engineer session reports 2256s while the task ran 17h, because restarts, stalls and turn endings are not folded into it. Anyone reasoning about cost or duration from session rows alone will undercount badly.

## Follow-ups

None recorded — no follow-up tasks were filed, and the task carries no linked tasks.

Two reviewer suggestions were left unfiled and remain open if anyone wants them: asserting the first `nav-menu-link` text/href on the home landing mount (the current tests cover desktop order for both routes and the for-clients mobile order), and re-capturing the declared shot at ≥1280px or with the phone menu open so the new label is visibly the thing being reviewed.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
