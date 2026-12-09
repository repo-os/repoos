## TL;DR

The 375px Done-column card jump was a box-model mismatch inside `BoardColumn.vue`'s virtualizer: synchronous measurement used the rendered border-box (`getBoundingClientRect().height`) while `ResizeObserver` updates used the content-box (`entry.contentRect.height`), an 18.1875px difference at phone width that compounding corrections could turn into the reported 36.375px jump. Measurements were normalized to the border-box, the virtual row stride was pinned to the existing 150px estimate, and real heights are now applied as per-card margin compensation. The unchanged zero-jump assertion passed 20 consecutive 375px runs; desktop and tablet behaviour was unchanged. Review verdict: **good to go**; close-out gate completed and the branch landed as `168bc1399df4ad463d7d5b6746baeee352573711`.

## Outcome

Shipped a measurement-consistency fix for the phone Work page Done column, which since #1307 reuses the windowed desktop column. The virtualizer keeps a fixed 150px row stride (prefix offsets now always derive from `ESTIMATED_HEIGHT`) and records actual rendered border-box heights separately for per-card `marginBottom` compensation, so newly rendered cards no longer move already-mounted ones as the window shifts. Both the initial observation path and the ResizeObserver callback now read `getBoundingClientRect().height`, removing the two-box-model discrepancy.

Verification, from the engineering round: the target large-board browser suite passed all five cases (375px phone, 768px, 1280px and the remaining variants); a temporary repeat harness ran the existing 375px measurement 20 consecutive times, each reporting `maxCardJumpPx: 0` and `clampedSteps: 0`. The assertion and threshold were not loosened, and no new UI was added. Diagnostic instrumentation and the temporary harness were removed before handoff.

A second, incidental fix landed in `src/commands/ui-smoke.ts` (+6/−0): `waitForWorkBoard` returned as soon as the board shell appeared, before fixture task `9001` had rendered, causing a smoke-test race. It now waits for that card; smoke passed at 1440, 390 and 320px. This is test synchronisation only.

Diff scope was `src/ui-app/src/components/BoardColumn.vue` (+35/−10) and `src/commands/ui-smoke.ts` (+6/−0), from base tree `df53785481fd37d65e20d84f47c47d89b4c3b919` to source tree `005cf5db017ec3cfecf6b154df8a7e3b5ec77cd2`.

Final verdict: review pass 1 returned `good to go` (state `ok`, relevance `still relevant`), the UI verification captured 1 of 1 declared shot with a clean console, the close-out gate completed in 187s, and the task closed `release:success`.

## Process stats

- **Created → done:** 2026-12-03T23:28:57Z → 2026-12-09T07:11:24Z, i.e. 5 days 7h 42m 27s. The task sat in `inbox`/`ready` until 2026-12-09T04:03:56Z; `ready → active` at 2026-12-09T04:04:00Z, giving 3h 7m 24s from the actual start of work to done.
- **Overrides:** `cli_override, model_override` recorded at 2026-12-09T04:03:52Z. The specific override values are not recorded in the facts; the resulting engineer session is listed as `codex` / `gpt-6-luna`.
- **Engineering rounds:** 1 recorded round (2026-12-09T06:57:48.631Z), engineer session started 2026-12-09T04:04:08.421Z, elapsed 9116s, status finished. No second engineering round.
- **Turn restarts:** six `engineer turn ended without a handoff` events — 04:24:12, 05:54:54, 05:59:50, 06:04:50, 06:10:35, 06:11:26 — all on the same engineer agent/model, no agent swap recorded.
- **Review rounds:** 1 pass (2026-12-09T06:59:13.375Z), reviewer agent `cursor`, model `composer-2.5`, elapsed 79s, finished. Routing session: `Model router (jev)`, model unknown, 0s.
- **Tokens:** engineer 128,979,773. Reviewer, routing, and overall cost are not recorded (`—`); total token and cost totals are not recorded.
- **Close-out:** gate 187s; done recorded 2026-12-09T07:11:24Z with `release:success`.

## What went wrong

- **First turn ended with no handoff (04:24:12).** The engineer exited cleanly while the task was still unresolved, having left height-cache changes in `BoardColumn.vue`. Codex stderr throughout the session shows repeated `failed to refresh available models: request timed out`.
- **Long stall and undeliverable nudges.** After the 04:24 turn end, no worktree activity was seen until 05:51:40, when the CTO sent a completion nudge. That message sat undelivered; the harness ended the turn at 05:54:54 specifically to deliver it. The same cycle repeated at 05:56:40 → 05:59:50, 06:01:40/06:04:46 (nudge held behind an already-queued message) → 06:04:50, and 06:06:40 → 06:10:35. Two further nudges (06:11:52, 06:48:21 area) were held because the handoff gate was running. Honest characterisation: long-running validation windows made the engineer look idle, and the nudge/queue machinery added turn churn rather than progress.
- **Codex tooling errors.** `write_stdin failed: Unknown process id 21331`, `Unknown process id 53572`, and multiple `Custom tool call output is missing for call id: …` entries. These coincided with the interrupted check runs and were worked around by rerunning, not root-caused.
- **Scoped check interrupted twice.** At 05:59:49 and 06:10:35 the `REPOOS_CHECK_CHANGED=main repoos check` run had not printed its final summary before the turn was ended; remote build and changed-path tests had passed but local guards had not finished. Each restart reran from the checkpoint; the eventually completed run reported all checks passed with no failed steps.
- **Handoff UI verification failure (06:32:42).** Two auto shots failed with `declared route / but the browser landed on /work` at phone 390x844 and desktop 1280x800. Resolved by 06:57:46 when verification passed with 1 of 1 shot captured and a clean console.
- **Smoke-test race.** `waitForWorkBoard` treated the visible board shell as readiness, before fixture card `9001` existed; fixed by waiting on the card. This was unrelated app behaviour, not a regression in the fix.
- **Preflight merge warning.** Merge reported `warn` on this task's own `work/*.md`; close-out took main's copy, so no action was needed.
- **Review did not re-run the 20× loop.** The reviewer relied on the gate plus the engineer's reported repeat run, and stated so explicitly.

## Learnings

- **One box model per virtualizer measurement.** Mixing `getBoundingClientRect().height` with `ResizeObserverEntry.contentRect.height` made an 18.1875px per-card delta, which compounding compensation could surface as a 36.375px jump. Worth a durable note in `docs/agent-ui-and-preview-conventions.md` (virtualized list measurement guidance) so the next windowing change starts consistent.
- **Fixed stride plus local compensation beats correcting global offsets.** Keeping prefix offsets on the 150px estimate and applying measured heights to the individual card isolates real card variation from scroll geometry.
- **Browser helpers must wait for content, not shells.** `waitForWorkBoard` synchronising on the board frame was the actual cause of the smoke flake; the concrete-card wait is the pattern to reuse. A line in the same UI conventions doc is the right home.
- **An intermittent bug needs a recorded repeat, not a single green run.** The 20-run zero-jump sequence is the artefact that made the acceptance criterion checkable; the reviewer's decision to trust rather than reproduce it shows the report must carry that evidence explicitly.
- **Long gates read as idleness to the watchdog.** Five-minute nudges during a multi-minute check produced six turn terminations. The mechanics belong in `docs/agent-workflow-rules.md` (or a short note near the CTO nudge documentation) rather than being rediscovered per task.
- **Dead state invites future bugs.** `heights` is no longer written and `actualHeights` remains unbounded, mirroring the old map; both are cleanup candidates, not blockers.

## Follow-ups

None recorded (Linked tasks: none). Two non-blocking reviewer suggestions were raised but no tasks were filed against them: removal/commenting of the now-dead `heights` map in `BoardColumn.vue`, and an optional 375px capture of the declared Work-board shot to match the bug report's width.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
