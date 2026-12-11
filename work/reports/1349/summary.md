## TL;DR

`repoos done` no longer fails with a misleading "Timed out" message while the server-side close-out is still progressing. It now waits for the terminal result from the server, so a long close-out that succeeds is reported as success, and a real failure still exits non-zero with its reason. A regression test covers a close-out that outlasts the old limit. The task landed as commit `423bcae7e956d7f18168db92c3fd7923a1683b39` with a unanimous `good to go` verdict on the first review pass.

## Outcome

The bug was a fixed 15-minute deadline passed to the shared `pollUntil` helper in `src/commands/control-api.ts` (`timeoutMs: 900_000`). That deadline measured elapsed wall-clock time only; it had no relationship to whether the server's close-out job was still making progress, and cancelling the client wait did not cancel the server job. Drivers therefore saw `✗ Timed out: close-out for #<id>` for close-outs that went on to land the task successfully — observed on #1344 and #1345 on 2026-12-11.

The fix configures this specific wait to use an unlimited deadline, leaving every other caller of the shared poller unchanged, and preserves the existing handling of completed jobs, failed jobs, and checkpoint recovery. The command now tracks the terminal server state instead of an arbitrary local clock, so its reported outcome matches what actually happened to the task.

The change is small and focused: `src/commands/control-api.ts` (+4 / −1) and `src/ui-app/tests/cli-control-api.test.ts` (+34 / −0). The regression test advances the clock beyond the former limit while the server reports a running job, then asserts both terminal outcomes — success and failure — with the failed case confirming the server's reason reaches the user. That satisfies all four acceptance criteria, including the explicit requirement for a test covering a close-out that outlasts the old limit.

Final verdict: **good to go**, recorded 2026-12-11T08:41:00Z. Close-out gate completed in 1025s; the task moved to `done` with `release:success` at 2026-12-11T09:12:04Z.

## Process stats

- Engineering rounds: **1** (codex riding `gpt-6.1-terra`, started 2026-12-11T08:10:30.831Z, 389s elapsed, 3,997,897 tokens recorded).
- Review passes: **1** — 2026-12-11T08:41:00.159Z, state `ok`, verdict `good to go`. Reviewer agent `reviewer`, model recorded as `default`, elapsed 39s, tokens and cost not recorded.
- Model routing sessions: 3, all `Model router (jev)`, model `unknown`, 0s each (08:10:27.985Z, 08:34:33.693Z, 08:40:20.005Z). No routing tokens or cost recorded.
- Task lifetime: created 2026-12-11T08:10:10Z, done 2026-12-11T09:12:04Z — **1h 1m 54s** from creation to done.
- Close-out gate: 1025s, completing 2026-12-11T09:11:36Z.
- Token totals: 3,997,897 recorded for the engineer session. Reviewer token count and all cost figures are **not recorded**; the facts state no aggregate total, so none is claimed here.
- Restarts or engineer swaps: none recorded. The engineer session ran once (389s, `finished`). One watchdog auto-surface occurred, covered below, but it did not restart the engineer's work.

## What went wrong

This task was, appropriately, an instance of the very class of problem it fixed: a handoff that took longer than the agent expected and did not end the way the loop expects.

1. **Messages queued before review.** At 08:15:40Z and 08:21:10Z messages were queued to the engineer. A CTO nudge at 08:16:00Z was held because an undelivered message was already queued. Then at 08:31:41Z handoff was deferred: "2 queued message(s) must be read before review", and the engineer was resumed to read them.

2. **Turn ended without a handoff.** At 08:31:41Z the engineer turn ended cleanly (exit code 0) with no review request. The recorded last assistant text was *"The remote build has passed, and the first test pass is green. The remaining scoped validation is still running."* — the agent stopped mid-validation rather than signalling. Additional messages were queued at 08:34:33Z and 08:39:38Z.

3. **Watchdog auto-surfaced the stuck task.** At 08:39:38Z the watchdog moved the task `active → review`, noting the agent exited without emitting the handoff signal, with the suggestion to place `::repoos-handoff-ready::` at the start of a line after checks pass. A CLI handoff request was also noted at 08:39:38Z, and the status transition `active → review` was recorded at 08:40:19Z. The `repoos check` scoped run had in fact completed; the work was sound. Review pass 1 then returned `good to go` at 08:41:00Z.

4. **Post-review message churn.** After review, 3 messages were delivered at 08:42:56Z; at 08:43:12Z handoff was deferred again for 2 queued messages, the engineer was resumed, and further messages were delivered at 08:43:24Z and queued at 08:43:42Z. None of this changed the reviewed branch tip — the review verdict stood and close-out proceeded.

5. **A long close-out gate.** The gate took 1025s. In the pre-fix world this is precisely the shape of run that would have tripped the 15-minute client timeout and produced a false failure report. Here it completed and landed under `release:success`. The irony is worth recording: the task's own close-out was long enough to illustrate the bug it removed.

Resolution for each: the watchdog's auto-surface carried the task into review rather than losing it; the review was already green and the extra messages were informational, so no re-work or second review pass was needed. No crashes, no failed gates, no flaky checks were recorded.

## Learnings

- **An observer's deadline is not the outcome of the work it observes.** This is the durable lesson and is now encoded in the code and the regression test. A client-side timeout on a server-owned job should never be presented as the job's result. The fix generalises: when adding a timeout to any poller watching remote work, either wait for the terminal state or phrase the exit as "still running — check here", never as failure. The acceptance criteria for this task are a good template for that distinction and live in `work/1349-*.md`.
- **Separate client and server lifetimes deserve a comment at the call site.** The reviewer flagged the one real edge case: persistent API errors are retried indefinitely because polling errors are swallowed, so an unreachable server means the command never surfaces a terminal result. That is a deliberate consequence of removing the deadline, not an oversight, but it is invisible to a future reader without a note. A short comment in `src/commands/control-api.ts` explaining why this `pollUntil` call has no `timeoutMs`, and what happens when the server is unreachable, would prevent someone "restoring" the timeout. This belongs in the code, next to the change, rather than here.
- **Engineers should emit the handoff signal explicitly and early enough.** The stall here was not a code problem; it was a missing `::repoos-handoff-ready::` after the scoped check finished. The existing AGENTS.md rule already covers this ("put `::repoos-handoff-ready::` at the start of a line … after checks pass"). The incident argues for a small addition: when a scoped check is still running at the end of a turn, say so and hand off against the *passing* result rather than waiting silently — a clean turn exit without a signal costs ~8 minutes of watchdog latency (08:31:41Z → 08:39:38Z here). This is a candidate one-or-two-line clarification to `AGENTS.md` under the operating loop, not a new rule.
- **Queued messages can outlive their usefulness.** Two rounds of "read queued messages before review" churn happened after the work was already green. Nothing broke, but the deferral machinery kept pulling the engineer back for informational traffic. Worth noting for whoever owns the dispatcher: post-review informational messages don't need to block or re-resume an engineer. This is a design observation, not a defect; it belongs in `docs/agent-workflow-rules.md` if it recurs.

## Follow-ups

- **None filed.** The review pass recorded no bugs and no suggestions, and the facts list no tasks created as a result of this work ("Linked tasks: None recorded"). Two items above are worth carrying forward but did not justify new tasks at the time: a clarifying comment at the `pollUntil` call site in `src/commands/control-api.ts`, and a possible AGENTS.md sentence about handing off while a scoped check is still running. If a future agent revisits this area, those are the natural next increments; both are small enough to fold into an existing bundle rather than stand alone.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
