---
id: "1327"
title: Remote Mac runners cannot capture running-app screenshots; make UI evidence possible without a desktop session
type: feature
status: done
priority: p1
area: general
merged_commit: fc6c416ff7aaec86628b12aec86cd5286021ae86
assigned_to: ai
created_by: t@t
branch: feat/remote-mac-runners-cannot-capture-runnin
created_at: "2026-12-09T18:34:30Z"
updated_at: "2026-12-10T09:28:14Z"
last_close_out_gate_ms: 1379865
last_close_out_gate_at: "2026-12-10T09:23:07.435Z"
review_passes: 4
review_rounds: 2
routing_switches: 1
routing_escalations: 1
handoff_signal_retry_count: 2
engineer_stall_resume_log: "[{\"at\":\"2026-12-10T08:00:05.342Z\",\"reason\":\"clean-exit-without-handoff\"}]"
---
## Problem
A remote Mac runner (the Mac mini used for JaiNotes Mac builds, reached over SSH) cannot produce screenshots of a running Mac app, so reviewers keep returning 'EVIDENCE-GAP-ONLY: running-app screenshots missing' and tasks loop for hours (JaiNotes #0189, #0191, #0201, #0203 on 2026-12-09/10, dozens of rounds). Diagnosed on the mini on 2026-12-10: (1) the user logged in at the console is a different account from the one the runner uses (peckjachowski vs nick) and its screen is locked, so the SSH account has no GUI session; (2) screencapture fails with 'could not create image from display' and the machine reports no display, i.e. it looks headless with no monitor or virtual display; (3) once those are fixed, macOS also needs a Screen Recording permission grant for the capturing process. Engineers reported 'no capturable display session' and could not get past it. On a developer's own Mac the same capture works only after the user approves a screen-recording prompt. Any RepoOS project with a native Mac or iOS app on a remote runner hits this.

## Desired UX
RepoOS gives reviewers and engineers a supported way to get UI evidence from a remote Mac runner, and tells the driver plainly when the runner cannot. Options to evaluate and combine: (A) Runner with a real desktop: auto-login for the runner account, screen lock and sleep off, an HDMI dummy plug or a virtual display, and Screen Recording granted (ideally via an MDM profile) to a small capture helper launched in the user's GUI domain (launchctl asuser or a LaunchAgent); one-time human setup, documented step by step. (B) Offscreen rendering in tests: render SwiftUI/AppKit views to PNG inside the test run (NSHostingView bitmapImageRepForCachingDisplay, SwiftUI ImageRenderer, or snapshot tests), needing no display or permission; good for component and layout evidence, not for real window behaviour such as sizing; may still need a window-server connection. (C) iOS Simulator screenshots via xcrun simctl io screenshot, which work headless and cover iPhone evidence. (D) A Mac with a screen (the owner's laptop) as a human-in-the-loop capture fallback. (E) Let the reviewer accept a clearly labelled alternative (unit tests plus offscreen renders) when the runner is flagged headless, instead of looping. Pick a default per runner type and record it.

## Acceptance criteria
- [ ] A runner capability check (for example repoos runners ... or a doctor command) reports whether the runner can capture a screenshot: console session present and unlocked, a display attached, screen-recording permitted, with the exact fix for each failure
- [ ] Runner setup guide in user-docs for option A, including the one-time steps that need the admin password
- [ ] Offscreen rendering helper or documented recipe for option B, proven on one SwiftUI view in this repo, with the limits stated. The JaiNotes Mac view proof is split into a held human task (needs the mini and the JaiNotes repo); the guide must say it is not yet proven on JaiNotes
- [ ] The reviewer/handoff evidence rules know a runner can be 'headless': they stop demanding running-app screenshots after one failed repair and accept the labelled alternative, instead of looping
- [ ] Engineers get a clear message when capture is impossible, so they stop retrying
- [ ] docs/ records the incident (the loop on JaiNotes Mac tasks) and the decision


## Notes for AI
Do not edit repoos.toml. Read the existing EVIDENCE-GAP-ONLY handling in user-docs/review-and-close-out.md and the shots code before changing it. The diagnosis above came from read-only commands on nick@mini (stat -f%Su /dev/console, who, ioreg CGSSessionScreenIsLocked, screencapture, system_profiler). Do not change login or privacy settings on the mini yourself; those need the owner. Related: #1323 (shared Android emulator guidance) for the same class of runner-environment guidance.

## Out of scope
Changing the JaiNotes app itself; buying hardware; disabling macOS security features machine-wide without the owner's explicit setup step.

## Evidence blocker
The SwiftUI example in examples/mac-offscreen has been rendered locally. The JaiNotes view and remote-runner proof remain unverified because JaiNotes source and the target runner are not available in this worktree. Please split the real-runner JaiNotes proof and any owner setup into a held human task, or provide access to the project and a suitable runner.

## Activity

- 2026-12-09T18:34:30Z · created · t@t
- 2026-12-09T18:34:31Z · needs_input
- 2026-12-09T18:34:33Z · body: Problem (added 1, removed 1)
- 2026-12-09T18:34:34Z · body: Desired UX (added 1, removed 1)
- 2026-12-09T18:34:36Z · body: Acceptance criteria (added 6, removed 1)
- 2026-12-09T18:34:38Z · body: Out of scope (added)
- 2026-12-09T18:34:39Z · body: Notes for AI (added 1, removed 1)
- 2026-12-09T18:34:40Z · needs_input
- 2026-12-09T18:34:44Z · status inbox→ready
- 2026-12-10T07:23:58Z · status ready→active, branch
- 2026-12-10T07:26:34Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1327 remains active and is **not ready for handoff**. I added a [remote Mac evidence guide](/Users/nick/code/nick/repoos-worktrees/feat/remote-mac-runners-cannot-capture-runnin/user-docs/mac-runner-evidence.md) covering desktop setup… · stderr: Reading additional input from stdin...
- 2026-12-10T07:32:53Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The task is still incomplete, so I have not requested handoff. The documentation and incident record are in place, and the scoped check passed for those changes. I also ran the SwiftUI rendering recipe locally and produced a 240 × 80 PNG; … · stderr: Reading additional input from stdin...
- 2026-12-10T07:38:21Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T07:38:22Z · note: handoff requested (cli)
- 2026-12-10T07:38:41Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The worktree is still **not ready for handoff**. The documentation and local SwiftUI example are in place, but the runner capability check and headless-aware review handling remain unimplemented. The JaiNotes view and remote-runner proof a… · stderr: Reading additional input from stdin...
- 2026-12-10T07:38:46Z · CTO nudge: held — handoff gate is running
- 2026-12-10T07:42:23Z · status active→review
- 2026-12-10T07:42:24Z · message_queued at 2026-12-10T07:42:24.070Z
- 2026-12-10T07:42:24Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-10T07:43:09Z · note: review pass 1: needs some work
- 2026-12-10T07:43:10Z · message_delivered: 1 message(s)
- 2026-12-10T07:43:10Z · status review→active
- 2026-12-10T08:00:05Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 1/3
- 2026-12-10T08:05:22Z · watchdog: auto-surfaced stuck task · status active→review · agent exited without emitting the handoff signal · next step: the handoff signal may not have been detected — ask the agent to put `::repoos-handoff-ready::` at the start of a line (preferably alone) after checks pass
- 2026-12-10T08:05:22Z · note: handoff requested (cli)
- 2026-12-10T08:08:45Z · CTO nudge: held — handoff gate is running
- 2026-12-10T08:13:05Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The branch contains the capture probe, headless-review handling, capture failure guidance, and setup documentation. **The task is not ready for handoff:** the required offscreen proof for a real JaiNotes Mac view is still missing. The avai… · stderr: Reading additional input from stdin...
- 2026-12-10T08:13:05Z · status active→review
- 2026-12-10T08:13:09Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-10T08:19:36Z · message_queued at 2026-12-10T08:19:36.099Z
- 2026-12-10T08:19:36Z · handoff failed · task-file handoff failed at check · remote validation failed: test failure: tests/invented-evidence-prompts.test.ts > invented evidence defaults (#0698) > includes invented-evidence checks in the built-in review mission on mini — fix it in the feature branch and re-run the gate
- 2026-12-10T08:19:40Z · note: review pass 2: needs some work
- 2026-12-10T08:19:42Z · status review→active
- 2026-12-10T08:19:45Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-10T08:22:02Z · message_delivered: 1 message(s)
- 2026-12-10T08:23:07Z · body: Evidence blocker (added)
- 2026-12-10T08:23:07Z · message_queued at 2026-12-10T08:23:07.877Z
- 2026-12-10T08:32:15Z · body
- 2026-12-10T08:37:09Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The review-prompt failure is fixed: the focused tests pass, and the remote validation suite passed. I also added and inspected a reproducible SwiftUI render at [swiftui.png](/Users/nick/code/nick/repoos-worktrees/feat/remote-mac-runners-ca… · stderr: (empty)
- 2026-12-10T08:42:15Z · watchdog: auto-surfaced stuck task · status active→review · agent crashed or was interrupted mid-turn — task-file handoff failed at check · remote validation failed: test failure: tests/invented-evidence-prompts.test.ts > invented evidence defaults (#0698) > includes invented-evidence checks in the built-in review mission on mini — fix it in the feature branch and re-run the gate · next step: check the transcript for an unanswered permission/approval prompt — see docs/adr/0005-agents-use-repoos-apis-for-privileged-operations.md
- 2026-12-10T08:42:16Z · note: handoff requested (cli)
- 2026-12-10T08:43:45Z · CTO nudge: held — handoff gate is running
- 2026-12-10T08:44:51Z · status active→review
- 2026-12-10T08:44:52Z · message_queued at 2026-12-10T08:44:52.416Z
- 2026-12-10T08:44:52Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-10T08:46:09Z · note: review pass 3: needs some work
- 2026-12-10T08:46:09Z · needs_input
- 2026-12-10T08:48:53Z · message_delivered: 1 message(s)
- 2026-12-10T08:49:57Z · message_delivered: 1 message(s)
- 2026-12-10T08:55:45Z · body: Acceptance criteria (added 1, removed 1)
- 2026-12-10T08:56:15Z · needs_input (review-rounds-exhausted) cleared for review again by human
- 2026-12-10T08:57:54Z · note: review pass 4: good to go
- 2026-12-10T09:23:07Z · close-out gate completed in 1380s
- 2026-12-10T09:28:14Z · status done→done, release:success
