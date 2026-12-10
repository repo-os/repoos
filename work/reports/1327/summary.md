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

RepoOS can now tell whether a remote Mac runner is able to capture UI evidence, says so plainly when it cannot, and no longer loops reviewers forever when a runner is genuinely headless. Shipped: a `repoos runners capture-check <host>` SSH probe, an actionable message for the `could not create image from display` failure, one bounded headless reconsideration in the review evidence policy, a runner setup guide, an incident/decision record, and a proven in-repo SwiftUI offscreen render example. The JaiNotes-on-the-mini proof was explicitly split out to a human-held task. Landed 2026-12-10 with review verdict `good to go` (pass 4).

## Outcome

The task came from a real loop: reviewers kept returning `EVIDENCE-GAP-ONLY: running-app screenshots missing` on JaiNotes Mac tasks running on an SSH-reached Mac mini that had no usable GUI session, so those tasks spun for hours. This branch gives the driver and the agents a supported path instead of an unbounded retry.

What shipped:

- **Runner capability probe.** `repoos runners capture-check <host>` (core in `src/core/mac-capture-probe.ts`, wired through `src/commands/runner-engineer.ts` and `src/commands/control-api.ts`, help text in `src/cli/help.ts`) reports the console account, screen-lock state, attached displays and the screen-recording preflight over SSH, with the fix for each failure. Unknown results fail closed — the probe never reports "ready" on a guess, and it documents that its own permission/session result is not proof about the separate capture helper running in the user's GUI domain.
- **Capture-failure guidance.** When macOS reports that it cannot create an image from the display, command captures (src/core/shot-command.ts) now surface a specific remedy rather than a bare failure, so engineers stop retrying the same command.
- **Headless-aware review policy.** `src/core/review-evidence-gaps.ts` plus `src/server/review.ts`: when a reviewer identifies a diagnosed headless runner (`HEADLESS-RUNNER` in the Evidence section), the server allows exactly one reconsideration after a failed evidence repair, in which clearly labelled offscreen renders and tests may support the view-level behaviour they actually demonstrate. It does not establish real window behaviour, does not override an explicit requirement for it, and the normal repair limit is unchanged.
- **Documentation.** `user-docs/mac-runner-evidence.md` (option A desktop setup with the one-time administrator steps, the offscreen and Simulator alternatives, and their limits), `docs/mac-runner-evidence-incident.md` (the JaiNotes loop and the decision), a pointer from `user-docs/remote-engineers.md`, and the headless rules documented in `user-docs/review-and-close-out.md`.
- **Offscreen example.** `examples/mac-offscreen/render.swift` with a committed rendered `swiftui.png` (240×80), verified locally. The guide states the example is not JaiNotes and that the remote-runner proof is outstanding.

Final verdict: **good to go** on review pass 4 at `09f09a1`; merged as `fc6c416ff7aaec86628b12aec86cd5286021ae86`.

## Process stats

- **Engineering rounds:** 2 recorded round reports (round 1 at 2026-12-10T07:42:22Z, round 2 at 2026-12-10T08:44:50Z). The engineer actually worked across many more turns than that — see below.
- **Review rounds:** 4 passes. Passes 1–3 `needs some work`, pass 4 `good to go`.
- **Wall clock:** created 2026-12-09T18:34:30Z, done 2026-12-10T09:28:14Z — 14h 53m from creation. It sat in `ready` until 07:23:58Z, so start-to-done was 2h 4m.
- **Close-out gate:** 1380s.
- **Agents and models:**
- Engineer: `codex` / `gpt-6.1-terra`. One recorded engineer session from 07:24:08Z, elapsed 2025s, status finished.
- Reviewer: `cursor` / `composer-2.5`, all four passes. Recorded reviewer sessions of 39s, 76s, 71s and 91s.
- Model router (`jev`): six routing entries, model recorded as `unknown`, all 0s.
- Restarts/swaps: no model swaps. One watchdog auto-resume of the engineer (`resume 1/3`, 08:00:05Z) and one crashed/interrupted turn (08:42:15Z). Three watchdog auto-surfacings converted silent exits into review requests (07:38:21Z, 08:05:22Z, 08:42:15Z).
- **Tokens and cost:** only one session reports tokens — the engineer session, 70,234,710. Reviewer sessions report either `—` or 0. Cost is not recorded for any session.

## What went wrong

**The engineer kept ending turns without the handoff signal.** Five turns ended cleanly with a prose "not ready" message and no `::repoos-handoff-ready::` (07:26:34Z, 07:32:53Z, 07:38:41Z, 08:13:05Z, 08:37:09Z), each time correctly refusing to hand off work it judged incomplete. The watchdog caught these three times and auto-surfaced the task to `review`; one was auto-resumed instead (`resume 1/3`). Resolution: the watchdog loop eventually pushed the work forward; no code fix was made for the signalling itself.

**A real gate failure on the first full handoff.** At 08:19:36Z the task-file handoff failed at check on a remote validation test: `tests/invented-evidence-prompts.test.ts > invented evidence defaults (#0698) > includes invented-evidence checks in the built-in review mission`. Cause was the evidence-repair cache lookup failing when a minimal config omits `cacheDir`. Fixed by falling back to the normal `.repoos` default; the prompt test and the evidence-gap tests then passed. That same failure was replayed at 08:42:15Z when the agent crashed mid-turn on it before the fix landed, which is what the watchdog was reading.

**A three-pass acceptance-criterion deadlock.** Passes 1–3 converged on one repeated class: *unproven offscreen recipe*. Pass 1 and 2 wanted a JaiNotes Mac view render; pass 2 partially cleared when the in-repo SwiftUI example landed; pass 3 still held out for JaiNotes. That criterion was not satisfiable in this worktree — JaiNotes source and the target runner were unavailable — and the engineer said so in every turn. Resolution: an `## Evidence blocker` section was added to the body at 08:23:07Z, review pass 3 escalated to `needs_input` (`review-rounds-exhausted`), and a human cleared it at 08:56:15Z after amending acceptance criterion 3 at 08:55:45Z to call for in-repo SwiftUI proof only. Pass 4 then marked the earlier JaiNotes finding superseded and returned `good to go`. Follow-up #1339 carries the real-machine JaiNotes proof.

**Probe behaves exactly as designed, which looked alarming.** On the local machine the probe reported the matching console account and an active display, but could not determine the lock state and reported the *probe's own* screen-recording preflight as denied. That is the intended fail-closed outcome, not a bug; it underlined that an SSH check cannot stand in for the capture helper's own permission. No change was needed.

**Predicted merge conflict did not bite.** Every review pass noted the task-file-only merge conflict on `work/1327-*.md`; close-out healed it and the release succeeded (`release:success`).

## Learnings

- **SSH reachability, a display listing, and permission granted to a different process do not add up to "the capture helper can capture a running window."** This is why the probe fails closed and scopes its answer. Already documented in `user-docs/mac-runner-evidence.md` and `docs/mac-runner-evidence-incident.md`; keep it there.
- **An offscreen render proves view content at a chosen size, not real window behaviour** (sizing, live window server interactions). Also in the guide.
- **`SwiftUI.ImageRenderer` needs the call site on the main actor.** The first invocation failed for that reason and the working recipe uses `MainActor.run`. Captured in `examples/mac-offscreen/render.swift`, so the next person doesn't rediscover it.
- **An acceptance criterion that names a machine and a repo the worktree cannot reach will loop until a human narrows it.** The useful pattern that emerged: declare the gap as a `## Evidence blocker` in the body early, file the unreachable part as a human-held task, and have the reviewer accept a proven in-repo analogue once the criterion is scoped to it. This belongs in `docs/agent-workflow-rules.md` next to the human-gated-work rule, not only in this report.
- **Ending an engineer turn with a prose "not ready" and no handoff signal is expensive.** The rule already sits in the `AGENTS.md` operating loop; this task is a worked example of the cost (five silent exits, three watchdog surfacings). Worth a one-line pointer from `docs/agent-debugging-and-incidents.md`.

## Follow-ups

- **#1339** — Human: prove the Mac offscreen render recipe on a JaiNotes Mac view on the mini (dependent, inbox, created 2026-12-10T08:55:53Z). Covers the acceptance-criterion gap this task could not satisfy: JaiNotes source and the target runner were not available in the worktree.
- No other follow-up tasks were filed. A local macOS `doctor` probe (as opposed to the SSH-only `capture-check`) was raised as an optional suggestion in review passes 2–4 but was not filed as a task.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
