## TL;DR

Four phone Work page defects — a Parked column that would not scroll and inert group headers, dead space in the filters sheet, mismatched Held/Human banner widths, and the move-to-done chip covering the floating + button — were fixed in a single engineering round and approved on the first review pass. One UI-verification failure (a declared shot highlight that matched nothing) was corrected before handoff. The task landed as commit `27101441de262464e1f56cc12737f7b3b8d1cfb3` with `release:success`.

## Outcome

The Parked slide on the phone Work page now scrolls vertically. The cause was structural: the Parked area is the last absolutely positioned slide in the mobile board track, and unlike the regular columns it had no inner scrollport — it inherited `overflow: hidden` while its card list grew past the viewport. It now has its own vertical scroll behaviour, contained overscroll, the existing touch-friendly vertical pan, and bottom clearance for the floating controls.

The Human/Held group headers now actually toggle. The expansion refs, toggles and persistence already existed for the desktop parked lists; the phone template simply rendered every category's cards unconditionally, so tapping a header changed state nothing consumed. Card rendering was split into three category-specific loops gated by the existing `humanExpanded` / `heldExpanded` / `archivedExpanded` refs, with `aria-expanded` added to the Human and Held controls. No new mobile-only state model was introduced, and groups toggle independently.

The filters sheet no longer has dead space under the search bar. `BoardQueueSearch` carries a flexible basis intended for the horizontal board search row; inside the vertical sheet that same flex growth stretched it. The sheet now overrides the search to a non-growing flex item using the full available width, without changing the shared component's board behaviour.

The Held and Human banners now share the same rendered width at phone widths. The Held panel sits directly in the drawer with 22px side margins; the Human notice sits inside `.drawer-quickbar`, which adds its own 16px phone padding, so a 6px inset was added to the Human notice inside that padding, scoped to phone layout only. Both notices use border-box sizing.

The integration status bar now reserves an 82px right lane and a constrained maximum width on phone, keeping the New task button's 54px footprint and a small gap unobstructed while the pipeline status stays visible.

Coverage: a 390px interaction test seeds one Human and one held task, asserts both groups start collapsed, opens Human then Held, and verifies each toggle reveals only its own cards. Verification also included `bun run build:ui`, `REPOOS_CHECK_CHANGED=main repoos check`, a changed-path run of 368 tests, a strict timing pass of 2 tests, and remote plus local UI smoke and rendered contrast audits.

Final verdict from review pass 1: `good to go`, flagged `EVIDENCE-GAP-ONLY`. The reviewer confirmed all four defects addressed and the scoped test present, but noted the declared capture is a desktop-width board frame rather than the ~390px Parked/filters/drawer/chip layouts, and that the scroll, sheet gap, banner parity and chip clearance fixes have no automated assertions (CSS-only). Neither was treated as blocking.

## Process stats

- **Engineering rounds:** 1 — 2026-12-09T08:26:55.014Z, engineer `codex` / `gpt-6-luna`.
- **Review passes:** 1 — 2026-12-09T08:27:57.265Z, reviewer `cursor` / `composer-2.5`, state `ok`, verdict `good to go`.
- **Created → done:** 2026-12-09T07:39:29Z → 2026-12-09T08:58:21Z, 1h 18m 52s.
- **Engineer session:** started 2026-12-09T07:39:56.875Z, elapsed 1913s, 40,650,846 tokens, cost not recorded, finished.
- **Reviewer session:** started 2026-12-09T08:27:01.221Z, elapsed 56s, tokens and cost not recorded, finished.
- **Routing session:** `Model router (jev)` / unknown, started 2026-12-09T08:26:56.991Z, 0s, finished.
- **Restarts / swaps:** none recorded.
- **Close-out gates:** completed in 168s (2026-12-09T08:36:17Z) and again in 666s (2026-12-09T08:57:14Z); done recorded 2026-12-09T08:58:21Z with `release:success`.
- **Diff:** 4 files — `IntegrationStatusBar.vue` +3/−2, `style.css` +14/−0, `WorkView.vue` +39/−1, `work-filter-persistence-qa-browser.test.ts` +30/−0. Base tree `5ee9499a95394c54bb59521c80b82507bde954c0`, source tree `1ba883b70336ab748bace195cbe8554555ce91fb`.

## What went wrong

**UI verification failed on the first attempt (2026-12-09T08:13:57Z).** The declared shot "Phone Work parked groups scroll and expand" targeted highlight `.mobile-parked-lists`, which matched nothing on `/work` at `http://127.0.0.1:36595/work`, producing a `missing-target` failure. The failure was queued and delivered to the engineer at 08:14:00Z. The shot declaration was revised (after body edits at 08:14:55Z and 08:18:47Z) to highlight `.work-page`, and the next run passed at 08:26:52Z: 1 of 1 shot captured with a clean console.

**Two `held` CTO nudges (08:06:55Z, 08:21:55Z)** — both recorded as "held — handoff gate is running". These were the managed gate doing its job, not faults; no action or intervention is recorded against either.

**Slow gate.** The engineer reported that the check took longer than the local UI build because RepoOS uploaded the branch for remote validation, ran the changed-path set and then repeated local guards, with rendered contrast audits notably slower locally than remotely. Both passed. The build emitted existing module-externalization and chunk-size warnings without failing.

**Close-out gate ran twice** (168s then 666s). The recorded facts do not state why it ran a second time or why that run was longer; that reason is not recorded.

## Learnings

- **A stateful header can still be inert because of template wiring.** Before inventing new state for a "toggle does nothing" bug, check whether the view already owns the refs and persistence and the template simply fails to consume them. This is a general triage habit worth keeping.
- **A horizontal gesture track is not a scrollport.** A slide inside a container that deliberately disables vertical overflow needs its own inner scrollport; inheriting the track's `overflow: hidden` silently clips content.
- **Flex settings do not transfer between axes.** A component with a flexible basis that is correct in a horizontal toolbar can open a large blank region in a vertical sheet; the host layout should declare its own growth contract.
- **Floating controls need horizontal reservations, not just z-index.** Two fixed elements at the same bottom offset cannot both be reachable through stacking order alone.
- **Declare shot highlights that exist in the DOM at the width you are reviewing.** The one gate failure here was a selector that only matches on wider layouts. That caution belongs in `docs/agent-ui-and-preview-conventions.md` alongside the existing shot-declaration rules.
- **Interaction tests should assert what the bug was.** The parked-group test is a good model; the reviewer's note that four of the fixes are CSS-only and unasserted is the honest counterpoint, and a candidate rule for future phone-layout work.

## Follow-ups

None recorded. Review pass 1 suggested adding 390px captures (Parked column scrolled, filters sheet with Priority under search, task drawer with both notices, active integration bar beside +) and an optional `aria-expanded` on the mobile Archived toggle, but no task was filed for either at the time of this report.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
