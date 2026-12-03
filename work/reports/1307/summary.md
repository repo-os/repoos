## TL;DR

#1307 replaced the phone-only “Needs attention” queue on the Work page with the same six status columns used on desktop, shown one at a time in a horizontal swipe track, with filters tucked behind a single button and a floating + for new tasks. Two engineering rounds and two review passes were needed: the first review caught an off-by-one in the carousel’s parked slide, which round 2 fixed. The final verdict was `good to go`, the scoped check passed, and the branch merged as `9a85b414ca828052dbabaa9c236d5a8017bf3c6e` with `release:success`.

## Outcome

The mobile Work page now renders the desktop board’s columns, in desktop order, one per screen, using the existing `BoardColumn` component rather than a second card renderer. Users swipe left/right between columns; a compact indicator and previous/next buttons show that more columns exist, and the current column’s label and task count stay in the header. Each column keeps its own vertical scroller, so the board uses the height between the app header and the bottom tabs.

Search, sort, priority, area, story, assignment, and human/held visibility controls live in a filter sheet teleported to `body` with `data-overlay-layer="floating"`. The sheet is closed by default, takes no vertical space when closed, and Reset clears the same URL filter keys desktop uses. A round floating + at the bottom right calls the existing `ui.openNewTask()` flow. Human, held, and archived tasks are collected into a final “Parked” slide so they stay reachable regardless of column visibility toggles. The selected column is persisted, defaulting on first visit to the first column containing a `needsInput` task, otherwise Active. Desktop markup is unchanged.

The board stays mounted while a task detail is open and is hidden with `v-show`, so returning from a task keeps the column and scroll position. Review pass 2 found no bugs and passed the browser console-error check; guard negative-test evidence was skipped because no check guard rules changed.

## Process stats

- **Engineering rounds:** 2 (round 1 at 2026-12-03T12:08:53Z, round 2 at 2026-12-03T12:51:00Z), both `codex` / `gpt-6-luna`.
- **Review passes:** 2, both `cursor` / `composer-2.5` — pass 1 `needs some work` (2026-12-03T12:10:33Z, 88s), pass 2 `good to go` (2026-12-03T12:52:08Z, 60s). Routing sessions (`Model router (jev)`, model unknown) ran 0s each.
- **Wall-clock, created to done:** 2026-12-03T09:38:16Z → 2026-12-03T15:07:21Z = **5h 29m 5s**. Of that, the task sat in `needs_input` from creation until a CLI/model override at 11:00:26Z moved it to `ready` (~1h 22m). The engineer session started 11:01:07Z and ran **5482s (~1h 31m 22s)**. The close-out gate itself took **200s**.
- **Tokens:** engineer **52,259,932**. Reviewer and routing token counts are not recorded. **Cost:** not recorded for any role.
- **Agents/models per role:** engineer — `codex` / `gpt-6-luna`; reviewer — `cursor` / `composer-2.5`; routing — `Model router (jev)`, model unknown. No agent restarts are recorded; a `cli_override`/`model_override` at 11:00:26Z preceded the start.

## What went wrong

- **Long initial hold.** The task was created `needs_input` and did not start until a CLI/model override at 11:00:26Z, roughly 1h 22m after creation.
- **Carousel index-bounds bugs (round 1 → review pass 1).** The track held six `BoardColumn` slides plus a seventh “Parked” slide, but `moveMobileColumn` clamped to `mobileColumns.length - 1`. On the last board column the right arrow looked enabled but did nothing, so only swiping reached Parked. Swiping to Parked set the index to `mobileColumns.length`, leaving `mobileActiveColumn` undefined and the header label/count blank — a violation of “name and count stay visible.” Dot indicators also never highlighted Parked, disagreeing with the `7 / 7` footer. Review pass 1 returned `needs some work`.
- **Round 2 initialization-order defect.** The new saved-index clamp watcher evaluated `mobileColumns` before `DRAFT_COL` was initialized; the first scoped check caught it. The watcher was moved below the column computeds and the check re-run.
- **Formatting failure.** Formatting failed once during round 2; the repository formatter was run and the required check re-run on the formatted tree.
- **Gate rejected literal colors.** An early gate run rejected the filter sheet’s literal scrim and shadow colors; they were replaced with the existing `--overlay-bg` and `--shadow-lg` tokens, which cover light and dark themes.
- **Test API misuse.** A test compile flagged `.exists()` on a wrapper returned by `get()`; the test now uses `find()`.
- **Remote validation instability.** Remote validation had intermittent host problems and slow bundle uploads; RepoOS retried on a second runner, and the final remote pass succeeded.
- **Queued check contention.** The local UI contrast audit and smoke run queued behind other Playwright work; the engineer kept the check running until both completed.
- **Undelivered review message / close-out stall.** After pass 2 turned `good to go` at 12:52:09Z, a message queued at 12:51:01Z was still undelivered at 13:58:43Z (`message_overdue`, 60m). The close-out gate did not complete until 15:04:54Z, roughly 2h 12m after the good-to-go verdict. Resolution is recorded only as the eventual close-out and `release:success`.
- **Shot gaps (non-blocking).** Both handoffs recorded “2 of 3 shots captured with clean console.” The standalone “Floating new task button” shot was not captured separately (the FAB appears in `default-1.png`), and no dark-theme phone capture was taken. Review flagged both as suggestions, not blockers.

## Learnings

- **Reuse the board column, not just its look.** Mounting `BoardColumn` kept task cards, card actions, task opening, and status order aligned with desktop automatically; the mobile navigation model can change without forking the card renderer.
- **One source of truth for filters.** Reusing the existing URL filter helpers in the sheet kept mobile and desktop state shareable and let Reset clear the same keys. Keep new filter surfaces on those helpers.
- **Inclusive slide ranges are easy to get wrong in five places.** When a horizontal track has an extra non-board slide, navigation bounds, scroll synchronization, position indicators, header content, and persisted indices must all describe the same inclusive range. The round-2 regression test now covers the transition to the final slide. This belongs in `docs/agent-ui-and-preview-conventions.md` (or a component-level note) so the next carousel doesn’t rediscover it.
- **Mind immediate-watcher initialization order.** A watcher with `immediate: true` that reads computeds must be declared after the constants those computeds depend on. Worth a line in the UI conventions doc.
- **Use theme tokens for overlays.** Literal scrim/shadow colors fail the hard-coded-color guard; `--overlay-bg` and `--shadow-lg` already carry light/dark values. This is already covered by the AGENTS.md conventions and the existing guard — the lesson is to reach for tokens first.
- **#0303 overlap.** Task #0303 describes an earlier touch-first mobile Work queue and appears obsolete in intent after this change; its status was deliberately left untouched. If that judgment holds, it should be recorded on #0303 itself rather than only here.

## Follow-ups

None recorded. No new tasks were filed for the issues met during this work (Linked tasks: none). Review left three un-actioned suggestions: declare a dedicated “Floating new task button” capture, add a dark-theme phone shot for the 375 px criterion, and mark #0303 obsolete. These were not filed as tasks and remain open recommendations.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
