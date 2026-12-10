## TL;DR

RepoOS now has one built-in deploy runner instead of a copied `auto-deploy.sh` per project: `repoos deploy <target>` plus a git-hook installer, four built-in target types (Android phone over adb, dev channel, Cloudflare site, app-download page), a shared lock/queue/marker layer, per-target state on the existing Deployments page, and design, migration and user docs. It merged as `66120295a425a688e2e30ffcaed5657a02e61a78` at 2026-12-10T05:01:35Z after one engineering round and three review passes (the last two `good to go`). Getting there took far longer than the code did: roughly nine hours of the task were lost to an engineer agent pinning a model that kept crashing, a watchdog/nudge loop, and two handoff-gate failures.

## Outcome

The task's stated problem was that deployment logic lived in each project's own `scripts/auto-deploy.sh` — Tiao, tuk-driver and wifipic each carried a copy, so the lock bug fixed in one (Tiao #0204, where a background adb server inherited the flock on fd 9 and queued runs waited forever) was still live in the others. This change moves the plumbing into RepoOS core and leaves only per-project differences in `repoos.toml`.

What shipped:

- **CLI and hooks:** `repoos deploy <target>` and `repoos deploy hooks install`, so projects stop carrying their own hooks (`src/commands/deploy.ts`, `src/core/deploy-hooks.ts`).
- **Runner:** `src/core/deploy-runner.ts` orchestrates a single build plus per-target dispatch. It re-reads `main` after acquiring the lock so only the newest commit builds (newest-main-wins coalescing), records last-success markers per target, and redacts tokens from logs.
- **Locking:** deliberately *not* a port of Tiao's `flock 9`. The runner reuses `acquireCrossProcessSlot` (`mkdir` slots plus heartbeat), releases the slot before long-lived children start, and writes waiting time into `status.json` so the UI can say "waiting for lock for N minutes". A regression test covers a detached child surviving after lock release.
- **Queue cap:** enforced via `deployQueueSaturated`, with a test — this was missing in the first handoff and added after review.
- **Markers:** per-target JSON files under `.repoos/deploy/markers/`, independent so a failed phone install does not advance the dev or site marker; `oldestMarkerCommit` uses `merge-base --is-ancestor`.
- **Target types:** phone (`deploy-phone.ts`, injected adb interface, port-scan discovery), dev channel (`deploy-publish-dev.ts`), Cloudflare site and app download (`deploy-publish-site.ts`), spawning through `deploy-spawn.ts`.
- **Config and UI:** `[deploy]` / `[[deploy.targets]]` parsed into `RepoOSConfig`, documented in `user-docs/deploy-targets.md` and `user-docs/configuration.md`, with an explicit Settings-UI exemption recorded in `docs/deploy-runner.md`; the Deployments page gained an "Auto deploy" panel driven by `buildDeployRunnerStatus`, plus a `deployments:autoDeploy` shot fixture.
- **Docs:** `docs/deploy-runner.md` (config shape, lock, queue, markers, how releases and Cloudflare publishing share one model) and `docs/migrating-to-deploy-runner.md`.

Acceptance was met as written: design doc, Tiao-equivalent behavior with fake-based tests including the inherited-descriptor regression, migration note, and user docs. Migrating Tiao, tuk-driver and wifipic was explicitly left out of scope.

**Final verdict:** review pass 3 at 2026-12-10T03:51:45Z — `good to go`, with the only caveat classed `STALE-EVIDENCE-ONLY` (the handoff screenshot was captured on `e5e406725`, not reviewed HEAD `66120295a`). Close-out completed in 1967s and recorded `release:success`.

## Process stats

- **Engineering rounds:** 1.
- **Review passes:** 3 — pass 1 `needs some work` (2026-12-09T23:45:55Z), pass 2 `good to go` (2026-12-10T01:42:32Z), pass 3 `good to go` (2026-12-10T03:51:45Z). Passes 2 and 3 were stale-evidence-only.
- **Wall clock:** created 2026-12-09T13:15:26Z → done 2026-12-10T05:01:35Z = **15h 46m 9s**. Close-out gate alone: 1967s.
- **Engineer:** started 2026-12-09T17:03:12Z on `gpt-6.1-terra` (codex); after repeated crashes and a human override at 2026-12-09T20:54:40Z, continued on `composer-2.5` (cursor), whose recorded session ran 4416s and ended on an error (missing engineering-report draft) before being resumed. 11 engineer session rows recorded; the gpt-6.1-terra rows run 372s–1042s.
- **Reviewer:** `composer-2.5`; two reviewer session rows recorded (79s and 94s) covering the three verdicts.
- **Debugger:** `opencode-go/deepseek-v4.1-flash`, 11 sessions of 3–16s (mostly crash triage around 2026-12-09T19:44–20:46Z).
- **Routing:** Model router (jev), model not recorded, 3 sessions, ≤1s each.
- **Tokens:** engineer session rows record 2,792,753 rising to 6,349,315 (the rows look cumulative across resumes; the final composer-2.5 row is 6,349,315). Reviewer, debugger and router token counts: not recorded.
- **Cost:** `—` on every session row; no cost total recorded.

## What went wrong

**The first six engineer turns produced no implementation.** From 2026-12-09T17:05 to 17:35 the engineer exited cleanly without handoff six times, each time reporting the runner was still incomplete and that it had only inspected Tiao's reference scripts and expanded a design draft. The watchdog auto-resumed it three times (17:22, 17:28, 17:34) and then escalated to `needs_input` at 17:40 ("3 automatic resume(s) … produced no handoff").

**Then a restart treadmill.** The watchdog restarted the engineer for "10m with no live process" at 17:50, 18:52, 19:55, 20:05, 20:15, 20:26, 20:36 and 20:46; the CTO issued nine `restart-stalled-agent (fresh)` actions between 17:57 and 19:44. Each new turn added another paragraph to the design draft and handed off nothing. Two `apply_patch` failures (17:58, 18:17) and `codex_models_manager` request timeouts (18:07) show the agent was also fighting its tooling.

**A pinned override blocked crash recovery.** From 19:44:55 the codex/gpt-6.1-terra engineer crashed repeatedly. Crash recovery fired 1/3, 2/3 and 3/3 within 30 seconds, but because a human-set task override (codex + gpt-6.1-terra) was pinned, RepoOS surfaced instead of switching. The same crash→surface cycle repeated at 19:55, 20:05, 20:16, 20:26, 20:36 and 20:46 — six more ten-minute watchdog restarts, each ending in an immediate crash. Resolution: the override was changed at 20:54:40Z (`cli_override, model_override`), and work only really began then.

**Nudge/queued-message loop.** From 21:07 onward the CTO sent completion reminders after 5m of worktree inactivity; when a message sat undelivered for 3m the turn was ended to deliver it. That produced 13 turns ending with exit code 143 ("ended to deliver a queued message") between 21:10 and 01:06. Several nudges were held because a message was already queued or the handoff gate was running. Three orphaned ssh processes (18m/13m/2m old) were reaped at 21:30:47.

**Handoff gate failure #1 — QA copy regression (22:15:43).** Remote validation failed `tests/deployments-context-qa-browser.test.ts > "a configured repo with no targets says so"` at 375/768/1280px on thinkpad. Cause: the engineer had narrowed the empty-state copy while wiring runner empty states, breaking the #1238 QA phrase match. Fixed by restoring shared phrasing that covers both `[[deployments]]` rows and `[deploy]` targets, and adding `runner` to API mocks.

**Handoff gate failure #2 — UI smoke timeout (01:00:17).** `repoos check` failed at `ui-smoke`: `waitForFunction: Timeout 30000ms exceeded`, followed by a deferred handoff because a queued message had to be read first. The engineering notes attribute this and other failures to machine load rather than the branch; the same check later passed.

**Missing engineering report blocked finalization (02:19:08).** Cursor exited with "Server finalization stopped at review: Engineering report draft is missing: `.repoos/engineering-report-drafts/1322.md`". Fixed by writing the draft; the same worktree was resumed. An orphaned engineer pid 16154 was adopted at 02:33:35.

**Interrupted turn and a slow gate (03:47:30, 04:17:32).** The watchdog auto-surfaced the task as stuck mid-turn, re-reporting the same QA test failure; a later handoff attempt failed with "server-side finalization timed out (deadline exceeded)". Orphaned `repoos check` processes were stopped at 03:47:19 and 04:01:27. The close-out gate then completed normally in 1967s.

**Review findings (pass 1, both fixed).** `deploy.queueCap` was documented and parsed but never enforced — exactly the pile-up class the task exists to prevent — and `oldestMarkerCommit` returned `commits[0]` rather than the oldest marker across pending targets. Pass 2 verified `deployQueueSaturated` and the ancestor-based marker logic with tests. Both later passes flagged only that the declared screenshot predated HEAD. Minor friction: after a WIP checkpoint commit during `repoos check`, worktree files were mode `444` and needed `chmod u+w`.

## Learnings

- **A pinned model override can turn a crash loop into a multi-hour stall.** Recovery correctly refused to override the human's pin, but nothing told the human that the pin was now the blocker. Worth a line in `docs/agent-debugging-and-incidents.md`, and ideally a surfaced reason that names the pin.
- **"Exited cleanly without handoff" is a failure mode, not a neutral outcome.** Six turns of draft-editing looked healthy to the process supervisor. The nudge interval and the auto-resume cap worked; the missing piece is detecting "no diff after N turns" as a distinct stall signal.
- **Delivering a queued message by killing the turn costs the work in flight.** Thirteen exit-143 turns is a large tax. This belongs with the driver notes rather than only here.
- **UI QA tests pin reader-facing phrases, not just panel presence.** Any copy change needs a grep across browser QA, shot fixtures and helper tables — extend `docs/agent-ui-and-preview-conventions.md`.
- **Stale shot evidence is a recurring review caveat.** All three passes saw a screenshot from an earlier tree; AGENTS.md already says to re-run on the final tree, so the practical rule is to re-capture after the last UI-affecting commit, not at first handoff.
- **The engineering-report draft is a hard prerequisite for finalization.** File `.repoos/engineering-report-drafts/<id>.md` before requesting review; a missing draft stops the server at review and wastes a cycle.
- **Design detail worth keeping:** the lock fix is architectural, not a patch — releasing the slot before long-lived children is what prevents the adb/Gradle descriptor inheritance that caused the original 58-run pile-up. It is recorded in `docs/deploy-runner.md`.
- **Deploy state on the Deployments page is marker-driven, not provider build logs.** The UI says so deliberately; keep that distinction if this panel grows.

## Follow-ups

None recorded — the task's Linked tasks section is empty.

The task body explicitly defers migration of Tiao, tuk-driver and wifipic from their own `auto-deploy.sh` to separate follow-up tasks; no ids for those were recorded here.

<!-- repoos:generated-changes -->
## Changed files

- M src/ui-app/src/views/DeploymentsView.vue: +3 / −0
