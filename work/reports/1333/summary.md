## TL;DR

Task #1333 was the periodic docs-staleness sweep: compare `user-docs/cli.md` with every command's `--help`, verify `AGENTS.md`'s cited paths/symbols/commands/task numbers, spot-check `docs/`, and leave a dated findings note. It merged as `2e5fe7ec21f0937a4f48a4a235383404e363b2cd` after one engineering round and one review pass (`good to go`). The edits were modest and provable; most of the 11h 7m 14s from creation to done was not editing but infrastructure: a build timeout and model swap, repeated UI-smoke failures under critical memory pressure (known flake #1332), three watchdog restarts while queued messages waited, and a handoff signal the watchdog had to surface.

## Outcome

The sweep shipped three kinds of fix, all in plain documentation:

- **CLI reference.** `user-docs/cli.md` was checked against the `--help` output of every command in `src/cli/index.ts`, in both directions (flag in help → present in page; flag in page → present in that command's help). Four gaps were closed: `shot --task`, `bundle add --test`, `uninstall --yes`, and whole missing sections for `repoos deploy`, `repoos reminder` and `repoos split`. Each new section links to the long-form page rather than duplicating it.
- **AGENTS.md.** Checked mechanically: every backticked repo path, all 23 cited task numbers against `work/<id>-*.md`, the named symbols (`recordOneShotSession`, `setDotEnvSecret`, `MODEL_PROVIDERS`, `ensureWorktree`, `cmdMv`, `getConfigSchema`, `pressureGuard`, `runPrompt`), the `just serve-noauth` recipe, ADR 0009, and the size ceiling. It measured 28,026 bytes, under the 30 KB limit. Two non-resolving backticked paths were deliberately left: the gitignored runtime `.repoos/budget-runtime.json`, and the generic `inputs/stories` wording (this repo keeps those directories separately). Rewording either would have weakened a correct rule.
- **`docs/` and `user-docs/`.** All 210 non-vendored Markdown files (175 under `docs/`, 35 under `user-docs/`) had their backticked repo paths resolved against git; roughly 60 named functions, config keys and env vars were grepped in `src/`; fifteen pages that name concrete code were read. The substantive finds were three dead paths in dated QA records (test files now under `src/ui-app/tests/`, contrast rationale now in `docs/contrast-audit.md`) and one false present-tense claim in `docs/remote-validation.md`: the ADR 0009 design section said the `[remoteEngineers]` `placement`, `maxPerHost` and `heartbeatTimeoutSeconds` keys "have Settings controls", although no `src/` file reads that block. That sentence now says the controls are planned and that nothing reads the block. Smaller path corrections landed in the check-failure and releases docs.
- **Findings note.** `docs/qa/2026-12-docs-staleness-sweep.md` records the method, a table of fixes, and the deliberate omissions ("Left alone"), including the code-side help-catalog gap.

No new task was needed for the leftovers: they are documented elsewhere or are a code gap rather than stale prose.

**Final verdict:** review pass 1 returned `good to go` / `still relevant`, with no bugs found. Shots were skipped (`no docs shot declared`). The close-out gate completed in 232s and the release reported success.

The reviewer did flag two imprecisions in the findings note: it listed `mergeBranch` / `validateCandidate` as AGENTS.md-cited symbols when they are not in that file, and implied `decisions` has a `cli.md` section like the three new ones when only the API table covers it. No round 2 is recorded, so those corrections were not made before landing.

## Process stats

| Item | Recorded value |
| --- | --- |
| Created → done | 2026-12-10T02:12:05Z → 2026-12-10T13:19:19Z, **11h 7m 14s** |
| Engineering rounds | 1 recorded (Round 1, 2026-12-10T12:37:15.572Z, `opencode` / `opencode-go/deepseek-v4.1-flash`) |
| Review passes | 1 (2026-12-10T12:39:24.260Z), verdict `good to go` |
| Engineer session A | `sonnet`, started 2026-12-10T09:10:14.648Z, 393s, 12,931 tokens, $0.5630660000000001, **errored** (build timed out after 120s) |
| Engineer session B | `opencode-go/deepseek-v4.1-flash`, started 2026-12-10T09:10:14.648Z, 6,377s, 863,312 tokens, $0.692755508, finished |
| Engineer combined (sum of recorded sessions) | 876,243 tokens, $1.2558215080000001 |
| Reviewer | `cursor` / `composer-2.5`, started 2026-12-10T12:37:29.752Z, 115s; tokens and cost not recorded |
| Routing | Model router (jev), model unknown, 0s; tokens and cost not recorded |
| Swaps / restarts | one model swap (sonnet → deepseek-v4.1-flash); one engineer stop by request (09:28:58Z); three watchdog restarts (11:15:29Z, 12:12:05Z, 12:26:23Z); three CLI/model override records (09:09:08Z, 09:27:24Z, 09:28:21Z) |
| Close-out gate | 232s |

## What went wrong

- **Late dispatch.** The task was created at 02:12:05Z but went `inbox → ready` at 09:09:26Z and `ready → active` at 09:09:50Z. The lost hours are not attributed in the record.
- **Build timeout and model swap.** The first engineer session (`sonnet`) errored with "build — timed out after 120s". The task was retried with `cli_override` / `model_override` at 09:27:24Z and 09:28:21Z; the previous engineer was stopped by request at 09:28:58Z and the work continued on `opencode-go/deepseek-v4.1-flash`.
- **Missing handoff signal.** At 10:04:33Z the watchdog auto-surfaced the stuck task, moving it `active → review` on the grounds that the agent "exited without emitting the handoff signal", with the suggested fix being to put `::repoos-handoff-ready::` on its own line after checks pass.
- **UI-smoke failures at handoff (twice).** At 10:08:07Z the handoff failed at check with `ui-smoke — smoke fixture task card: waitForFunction: Timeout 40000ms exceeded`; at 11:12:23Z it failed again after two automatic retries with the identical message. Both occurred while the pressure guard reported critical memory pressure and match the known UI-smoke-under-load flake #1332; the same smoke passed in isolation. It was resolved by retrying, not by a code change.
- **Turns ended just to deliver queued messages.** Three engineer turns exited cleanly without a handoff (exit code 130) expressly so a queued message could be delivered: 10:22:10Z, 10:27:38Z and 11:02:38Z. In each case the last assistant text shows the engineer mid-diagnosis (chasing the smoke flake, then six `handoff.test.ts` failures).
- **Three watchdog restarts.** At 11:15:29Z, 12:12:05Z and 12:26:23Z the watchdog restarted the engineer because a queued message had waited 3m with no live process.
- **Serialized check wait.** At 11:57:09Z the watchdog escalated the check wait: "waiting for serialized local fallback (1 ahead, position 2); wait exceeds the handoff deadline for 30m". It cleared at 11:59:50Z when the check started.
- **A real regression, not a flake.** The handoff's full test run showed `easter-eggs-1026.test.ts` pins the literal `repoos uninstall` heading. Moving `[--yes]` into that heading broke it. The fix was to keep the pinned heading and put the flag in the body; the test then passed.
- **Noisy nudges.** Numerous CTO nudges fired during the run, most recorded as "held — handoff gate is running" or "an undelivered message is already queued"; none required human input.

## Learnings

- **Resolve paths in the root the document assumes.** Three of the five apparent "missing path" clusters were correct relative-path uses (`scripts/check-links.ts` from `user-docs/`, `scripts/fixture-qa.ts` from `mobile/`, `src/index.ts` from `telegram-manager/`). A naive repo-root resolver reports them as dead and "fixing" them would introduce bugs. This belongs in the sweep methodology, alongside `docs/qa/2026-12-docs-staleness-sweep.md`.
- **Correct historical records only where a command would now fail.** Dated QA notes and proposals are records; rewriting their reasoning destroys evidence. Fix reproducibility (dead commands/paths), leave the rest.
- **`--help` completeness and page completeness are separate checks.** A page can omit a whole real command, and the help catalog in `src/cli/help.ts` can omit it too (`deploy`, `reminder`, `split`, `decisions` are absent there). Run both directions, and treat the help gap as code work.
- **Scripted breadth plus targeted reading.** Path extraction, symbol-set membership via one `rg` pass, and flag diffing covered a 210-file corpus; a per-symbol `grep -r` loop timed out. Spend reading budget on pages that name concrete code.
- **Doc headings can be pinned by tests.** Before editing a heading, check for literal assertions (here `easter-eggs-1026.test.ts`). Worth a line in `docs/agent-workflow-rules.md` or the QA note.
- **The UI-smoke-under-load flake is environmental.** Reproduce in isolation before treating it as a real break; `docs/debugging-check-failures.md` (touched by this task) is the right home for that guidance.
- **Findings notes can themselves drift.** The reviewer caught two inaccuracies in the new note, showing the note needs the same "prove it against the code" treatment before a future sweep trusts it.

## Follow-ups

None recorded — Linked tasks is empty. The reviewer suggested a small follow-up to add `deploy`, `reminder`, `split` and `decisions` to `src/cli/help.ts`; it is listed under "Left alone" in the findings note, but no task id was filed for it.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
