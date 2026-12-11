## TL;DR

`repoos driver brief` no longer recommends starting human-assigned, held, or dependency-blocked tasks. The brief now consumes the same dependency-aware eligible-task list the server already computes for `repoos watch --needs-driver`, instead of independently scanning every ready task. One engineering round, one review pass (“good to go”), merged as `7968534efd74e28075e83d37b1c042e2361a6d92`.

## Outcome

The bug was contradictory driver advice: the 2026-12-11 brief listed “CTO Start #0794 / #0852 / #0887 / #1095 — Ready and not running” under Next actions while the same brief showed them as “Assigned to you” and three as held. The assembler already had authoritative eligibility from the dispatch selector, including git-aware dependency blockers, and attached it for watch. The recommendation builder ignored that and selected all non-archived ready tasks without a running agent or close-out.

The fix passes the eligible IDs into the brief builder; the builder exposes that list to both watch and start recommendations, while keeping its existing running-agent and close-out checks. This preserves the selector’s treatment of hold tags, expired holds, human assignment, needs-input flags, and dependency blockers. The change touched `src/core/driver-brief.ts` (+6/−2), `src/server/driver-brief.ts` (+2/−1), `src/ui-app/tests/driver-brief.test.ts` (+1/−0), and `src/ui-app/tests/watch-driver.test.ts` (+30/−1). Table-driven tests cover human-assigned, held, and unmet-dependency exclusion through both consumers, plus positive cases for an eligible task and an expired hold.

Review pass 1 returned **good to go**, with no bugs found. Shots were skipped because the diff touches no capture target’s globs. The close-out gate completed in 941s, and the task finished with `release:success`.

## Process stats

- **Timestamps:** created 2026-12-11T13:41:07Z; ready 2026-12-11T19:19:39Z; active 2026-12-11T19:19:42Z; done 2026-12-11T19:59:59Z.
- **Wall clock:** 6h 18m 52s created-to-done, of which 5h 38m 32s was before the task went ready; 40m 17s from active to done.
- **Rounds:** 1 engineering round; 1 review pass.
- **Engineer:** codex, model `gpt-6.1-terra`; session started 2026-12-11T19:19:46.005Z, elapsed 1,283s, 5,494,849 tokens, cost not recorded; status finished.
- **Reviewer:** GitHub Copilot, model `default` (sessions table labels the agent `reviewer`); started 2026-12-11T19:41:55.343Z, elapsed 54s, tokens not recorded, cost not recorded; status finished.
- **Routing:** Model router (jev), model unknown; two sessions started 2026-12-11T19:19:42.437Z and 2026-12-11T19:41:53.609Z, 0s each; tokens and cost not recorded.
- **Restarts or swaps:** none recorded.
- **Totals:** 5,494,849 tokens recorded (engineer only; reviewer and routing not recorded). Cost total not recorded. Close-out gate: 941s.

## What went wrong

- **Flaky UI smoke test on the first remote scoped check.** Build, tests, and the contrast audit passed, but the smoke test timed out waiting for a fixture card. It passed locally in isolation, and a complete retry passed both on the remote runner and locally. No code change was made for it.
- **Status alone was not enough for dependency eligibility.** Dependencies are git-aware, so the brief builder could not determine blocked tasks from task status. Resolved by passing the server’s already-computed blocker list through rather than duplicating the logic.
- **Preflight reported the task’s own work-file conflict.** Close-out resolved it using main’s copy, as usual.
- **No crashes, stalls, failed handoffs, or restarts recorded.**

## Learnings

- **Start recommendations need one source of truth.** The brief and watch diverged because the brief rebuilt readiness independently. Start advice should always come from the dispatch selector’s eligible list. This belongs in `docs/driver-notes.md` (and fits the driver section of `AGENTS.md`).
- **Eligibility is git-aware, not status-only.** Any consumer of “can this task start?” must use the server’s dependency-blocker result, not a fresh scan of task metadata. Same place in `docs/driver-notes.md`.
- **Distinguish a flaky gate check from a real defect.** The smoke timeout passed in isolation and on full retry with no code change; that is a rerun-and-record case. This matches the guidance in `docs/debugging-check-failures.md`.

## Follow-ups

None. The only linked task, #1352, is a dependency (driver alerts not repeating already-seen items and saying why) that predates this task, not a follow-up filed because of issues met here.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
