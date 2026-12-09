---
id: "1317"
title: Visible UI changes can skip screenshots and still get a green review
type: feature
status: done
priority: p1
area: [core, web]
merged_commit: cc1bc7a39900d0e9c8eba990239c18ba1916b67d
assigned_to: ai
created_by: t@t
branch: feat/visible-ui-changes-can-skip-screenshots-
cli_override: codex
model_override: gpt-6-luna
created_at: "2026-12-09T05:45:48Z"
updated_at: "2026-12-09T13:10:36Z"
last_close_out_gate_ms: 1611405
last_close_out_gate_at: "2026-12-09T12:34:42.378Z"
review_passes: 2
last_check_failure: "repoos check at 2026-12-09T10:11:11.276Z: repoos check failed: ui-smoke — UI smoke test failed: goto: Timeout 20000ms exceeded."
review_rounds: 1
---
## Problem
A project whose UI is not a web page (a native Android app here) has no matching capture target, so handoff records 'shots: skipped — the diff (N changed paths) touches no capture target's globs — no UI change to capture' even when the task adds a whole new screen. Observed twice on one project: an Android task that added a new page, and its engineers' own emulator capture attempts did not produce clean screenshots. The reviewer then passed the task from code and unit tests alone, so a new page shipped that no human or agent had looked at. The same applies to any project without a web preview, so this affects every non-web RepoOS user. The skip is silent about being a gap: it reads as 'nothing to check'. Source: the skip reason in src/server/shot-capture.ts (the branch where targets resolves empty).

## Desired UX
1) When a task's acceptance criteria or title describe user-visible UI but no capture target matched, handoff says so plainly ('UI change with no screenshot') instead of 'no UI change to capture', and the reviewer treats missing evidence as a gap it must flag, not a pass. 2) Projects can declare a non-web capture target (a command that produces screenshots, for example an emulator or simulator script) in repoos.toml, with globs, so native UI diffs resolve to it. 3) Screenshots an engineer produced during a check should land in an ignored report directory, not the worktree, so the check's drift guard does not fail (also seen in that project).

## Acceptance criteria
- [ ] A diff that adds or changes UI files with no matching capture target is reported as 'visible change, no screenshots', not as 'no UI change'
- [ ] Reviewer prompt: a visible change with no screenshots or a recorded manual check cannot get 'good to go'; it asks for evidence
- [ ] A custom (non-web) capture target can be configured with a command and globs, documented in user-docs, with a Settings control per the repo rules
- [ ] Screenshots written during a scoped check do not trip the worktree-drift guard
- [ ] Tests for each, including a diff of only native UI files
- [ ] Docs updated where they describe shot capture

## Notes for AI
Reproduction source: the JaiNotes project's tasks 0182 (new Android page) and 0187; see their reports under work/reports. Keep the reviewer change advisory-only, consistent with AGENTS.md. Do not edit repoos.toml beyond what the task needs.

## Out of scope
Building emulator or simulator tooling inside RepoOS itself; a project supplies its own capture command.

## Activity

- 2026-12-09T05:45:48Z · created · t@t
- 2026-12-09T05:45:52Z · needs_input
- 2026-12-09T05:46:05Z · body: Problem (added 1, removed 1)
- 2026-12-09T05:46:13Z · body: Desired UX (added 1, removed 1)
- 2026-12-09T05:46:19Z · body: Acceptance criteria (added 6, removed 1)
- 2026-12-09T05:46:25Z · body: Out of scope (added)
- 2026-12-09T05:46:29Z · body: Notes for AI (added 1, removed 1)
- 2026-12-09T05:46:29Z · needs_input
- 2026-12-09T05:46:34Z · priority, area
- 2026-12-09T08:34:04Z · cli_override, model_override
- 2026-12-09T08:34:09Z · status inbox→ready
- 2026-12-09T08:34:14Z · status ready→active, branch
- 2026-12-09T08:51:55Z · message_queued at 2026-12-09T08:51:55.776Z
- 2026-12-09T08:51:56Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T08:55:06Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T08:55:06Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: The remote scoped suite is progressing through the changed-path test set, including handoff and UI verification suites; the cases shown so far are passing. It is a large run, so I’m letting RepoOS complete it rather than handoff on a parti… · stderr: Reading additional input from stdin... 2026-12-09T08:36:06.716090Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /Users/nick/code/nick/repoos-worktrees/feat/visible-ui-changes-can-skip-screenshots-/src/server/ui-handoff-gate.ts: import { planAutoCapture } from…
- 2026-12-09T08:55:07Z · message_delivered: 1 message(s)
- 2026-12-09T08:56:57Z · message_queued at 2026-12-09T08:56:57.554Z
- 2026-12-09T08:56:57Z · CTO nudge: sent engineer a completion reminder after 5m without worktree activity
- 2026-12-09T08:57:18Z · CTO nudge: held — an undelivered message is already queued
- 2026-12-09T09:00:07Z · queued message undelivered for 3m and the engineer produced no output — ending the turn so it is delivered
- 2026-12-09T09:00:08Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: ended to deliver a queued message (exit code unknown) · last assistant: Remote validation has not emitted progress yet. I’m leaving the gate running and checking the worktree only after it completes, since the check creates a checkpoint for the exact tree it tests. · stderr: 2026-12-09T08:55:10.967395Z ERROR codex_core::util: Custom tool call output is missing for call id: call_790d4dfcf44748a195add02682fe8ef2 2026-12-09T08:55:19.489269Z ERROR codex_core::util: Custom tool call output is missing for call id: call_790d4dfcf44748a195add02682fe8ef2 2026-12-09T08:56:03.509812Z ERROR codex_cor…
- 2026-12-09T09:00:08Z · message_delivered: 1 message(s)
- 2026-12-09T09:01:57Z · CTO nudge: held — handoff gate is running
- 2026-12-09T09:18:14Z · handoff failed · remote validation failed: test failure: tests/shot-command.test.ts > handoff capture plans a command target (#0761) > skips with an actionable reason when the diff matches no capture target on thinkpad — fix it in the feature branch and re-run the gate
- 2026-12-09T09:18:15Z · message_queued at 2026-12-09T09:18:15.304Z
- 2026-12-09T09:21:23Z · watchdog: restarting engineer because a queued message waited 3m with no live process
- 2026-12-09T09:21:28Z · message_delivered: 1 message(s)
- 2026-12-09T09:40:16Z · body
- 2026-12-09T09:46:57Z · status active→review
- 2026-12-09T09:46:57Z · message_queued at 2026-12-09T09:46:57.676Z
- 2026-12-09T09:46:58Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-09T09:48:07Z · note: review pass 1: needs some work
- 2026-12-09T09:48:08Z · message_delivered: 1 message(s)
- 2026-12-09T09:48:08Z · status review→active
- 2026-12-09T10:05:11Z · body
- 2026-12-09T10:05:11Z · body
- 2026-12-09T10:11:07Z · message_queued at 2026-12-09T10:11:07.957Z
- 2026-12-09T10:11:10Z · message_delivered: 1 message(s)
- 2026-12-09T11:12:09Z · CTO nudge: held — handoff gate is running
- 2026-12-09T11:27:39Z · status active→review
- 2026-12-09T11:27:40Z · message_queued at 2026-12-09T11:27:40.575Z
- 2026-12-09T11:27:41Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-09T11:28:54Z · note: review pass 2: good to go
- 2026-12-09T12:34:42Z · close-out gate completed in 1611s
- 2026-12-09T12:36:06Z · status done→done, release:success
- 2026-12-09T13:10:36Z · message_dropped: 1 queued message(s) discarded — task is done
