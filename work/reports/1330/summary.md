## TL;DR

`repoos check --changed main` now also runs tests whose text mentions a changed file, not just tests that import it — closing the gap that let #1318 land and turn main red. One engineering round on Claude Code/sonnet, one review pass (`good to go`), merged as `9dc7361`. The code change took roughly three hours of the four-and-a-half-hour task; most of the remainder went to queued-message stalls, a watchdog restart, two check-wait escalations and a failed handoff caused by a closed browser in the contrast audit.

## Outcome

Scoped selection previously took the union of Vitest's `--changed` import graph and the always-run safety suites. That misses a real class of tests: ones that *read* a file's text instead of importing it — for example a UI test that regex-matches the CSS in `IntegrationStatusBar.vue`. When #1318 edited that component, no test was selected, the task landed, main went red, and every later close-out failed until #1319 repaired three tests.

`scripts/select-test-files.mjs` now adds a third set. For each path in `git diff --name-only <base>`, it builds needles — the basename with extension, or `parentdir/basename` for generic stems like `types`, `index` or `style` — and selects every test file whose content contains one. Changed tests and `work/`, `docs/` and `user-docs/` paths are excluded. The file reader is injectable so the selection logic is tested without touching the filesystem. Parsing `readFileSync` calls was considered and rejected as brittle; the plain text match is cheap and covers the regex-over-source case.

The always-run safety suites are unchanged, and `user-docs/check.md` now documents how scoped selection works and where it stops. `src/ui-app/tests/changed-test-safety.test.ts` gained a regression test for the #1319 path. The diff was small: `scripts/select-test-files.mjs` +57/−3, `src/ui-app/tests/changed-test-safety.test.ts` +34, `user-docs/check.md` +12.

Final verdict: **good to go** on review pass 1; close-out succeeded (`release:success`) and the branch merged as `9dc7361ba09cb8bb63d29e3b8afba09d9405fe2a`.

## Process stats

- **Engineering rounds:** 1 (Claude Code, sonnet).
- **Review rounds:** 1 pass, verdict `good to go`, reviewer on cursor/composer-2.5.
- **Wall clock, created → done:** 2026-12-10T02:11:46Z → 2026-12-10T06:34:14Z, about 4h 22m.
- **Started → handed off:** task moved `ready`→`active` at 02:20:04Z and `active`→`review` at 05:25:38Z.
- **Close-out gate:** completed in 3058s (about 51 minutes), done recorded at 06:34:14Z.
- **Engineer session:** started 02:20:17.934Z, 1354s elapsed, 3,550 tokens, cost 0.8882 USD.
- **Reviewer session:** started 05:26:07.613Z, 62s elapsed, tokens and cost not recorded.
- **Routing step:** model router (jev), started 05:25:51.932Z, 1s, model recorded as unknown.
- **Restarts/swaps:** one watchdog restart of the engineer (04:18:45Z, after a queued message waited 75 minutes with no live process) and one earlier watchdog restart flagged at 02:33:46Z. One `cli_override` and one `model_override` were recorded at 02:19:45Z; the values are not recorded.

## What went wrong

**Stalled message delivery, twice.** A message queued at 02:25:25Z sat undelivered until the watchdog restarted the engineer at 02:33:46Z ("queued message waited 8m with no live process"); two messages were delivered at 02:35:42Z. The pattern repeated later: a message queued at 03:03:30Z could not be delivered, so the turn was ended deliberately at 03:06:30Z to flush it (exit code 143). That turn exited without a handoff, and the watchdog auto-surfaced the task at 03:13:47Z with the note that the handoff signal was not detected. A later message queued at 03:42:39Z went overdue for 60 minutes, was flagged at 04:03:57Z and again at 04:19:04Z, and only reached the engineer after the 04:18:45Z restart.

**Machine pressure held new work.** CTO nudges at 02:44:47Z and 02:56:09Z were held by the pressure guard (swap in/out 17.2 MB/s over 15.118s, then 3.9 MB/s over 28.425s, both against a 1.0 MB/s limit; system load 3.3× and 4.0× per CPU against a 3× limit; CPU idle 5%). These cleared without intervention. Later nudges at 02:26:42Z, 03:08:36Z, 03:43:39Z, 04:43:04Z and 05:08:21Z were held simply because a message was already queued or the handoff gate was already running.

**Two abnormal check waits.** At 03:17:47Z the watchdog escalated a wait for the serialized local fallback (1 ahead, position 2), beyond the 30-minute handoff deadline; it recovered at 03:40:56Z. At 04:53:43Z another escalation: waiting for a local check slot (2 ahead, position 3), behind #1322's check, with the slot holder dead for 10s. That cleared at 04:55:33Z.

**A failed handoff on a flaky gate.** At 03:42:40Z the handoff failed at `repoos check` with `rendered contrast audit errored: evaluate: Target page, context or browser has been closed`. Two orphaned run processes from that attempt (pids 16944 and 16964) were stopped immediately afterwards, and a third orphan (pid 51245) was stopped at 04:40:57Z. The gate passed on a later run; nothing in the change itself addressed the browser closure.

**Review and close-out were clean.** Screenshots were skipped (docs site, no docs shot declared), review pass 1 returned `good to go` at 05:27:10Z, and close-out completed on the first attempt.

## Learnings

**Text-reading tests are an import-graph blind spot, and a basename needle is the cheap fix.** Import analysis can never see a `readFileSync` or a regex-over-source test; a substring match on the basename (or `parentdir/basename` for generic stems) covers it at union cost only. That reasoning lives in `user-docs/check.md` alongside the documented limits, which is where a future reader should look — the important caveats being that tests building paths from variables (e.g. `page-height-browser.test.ts`, which names `IntegrationStatusBar` but not the literal `IntegrationStatusBar.vue`) stay out of scope, that a very short non-generic stem needs the `parentdir/basename` form, and that unrelated tests mentioning the same basename will run unnecessarily.

**Generic filenames need the directory prefix or the needle over-matches.** `index`, `types` and `style` as bare needles would drag in large parts of the suite; the dir/basename rule is what keeps the fallback fast, which was an explicit constraint in the task.

**An engineer turn ended to flush a queued message loses the handoff.** Ending a turn cleanly to deliver a message produced exactly the "exited without emitting the handoff signal" case AGENTS.md warns about, then cost a watchdog recovery. The mitigation is already written down: put `::repoos-handoff-ready::` on its own line after checks pass rather than relying on prose; this belongs in AGENTS.md's existing handoff guidance, not in a new doc.

**Check waits behind other tasks are normal and self-clearing.** Both escalations cleared on their own (23 minutes and 2 minutes respectively), which is consistent with AGENTS.md's "a queued check is normal — keep waiting" rule. No threshold or gate change is warranted.

**The rendered contrast audit can die with the browser closed.** This is a harness flake, not a code failure, and it fails closed at handoff as designed. Worth watching; one occurrence is not enough to justify a change.

## Follow-ups

None filed. The Linked tasks section records no tasks created because of problems met on this one.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
