---
id: "1357"
title: "Shared iOS simulator: reuse one per host, like the shared Android emulator"
type: feature
status: done
priority: p2
area: [core, docs]
merged_commit: d1da93f33d3a4867cf19150cc9cef6026ab0776b
assigned_to: ai
created_by: t@t
branch: feat/shared-ios-simulator-reuse-one-per-host-
created_at: "2026-12-11T14:46:03Z"
updated_at: "2026-12-12T07:51:21Z"
last_close_out_gate_ms: 1660063
last_close_out_gate_at: "2026-12-12T07:25:04.300Z"
review_passes: 7
last_check_failure: "repoos check at 2026-12-12T03:23:56.510Z: repoos check failed: reused check inputs changed during handoff — run the check again"
review_rounds: 2
routing_switches: 1
routing_escalations: 1
dev_error_count: 1
---
## Problem

#1323 / #1324 made projects on one host share a single Android emulator, but left iOS simulators out. On 2026-12-11 the squire project on the Mac mini (10 cores, 16 GB) created a new simulator for every iOS check and deleted it afterwards. First boot starts hundreds of processes; load average passed 100 and the pressure guard held all new work. JaiNotes on the same host already reuses a persistent test simulator.

## Acceptance criteria

- [ ] The shared-host guide (user-docs, next to `shared-android-host.md`) says: reuse one persistent simulator per project or host, never create one per run, only one user at a time, reset app state rather than recreate the device, never touch another project's simulators.
- [ ] It includes a reference wrapper (like `~/bin/emu`) with start/stop/status and a lock that is released if the holder dies.
- [ ] Heavy-job accounting counts a booted shared simulator the way it counts the shared emulator, or the task records why not.
- [ ] Agent instructions that RepoOS gives iOS projects point at the guide.

## Notes for AI

Squire's project-side change is its own task (squire #0028). JaiNotes notes that a reused simulator once needed `simctl erase` before a full UI test run (`repoos/docs/ios-app.md` there); cover that case.

## Activity

- 2026-12-11T14:46:03Z · created · t@t
- 2026-12-12T02:26:25Z · status inbox→ready
- 2026-12-12T02:26:27Z · status ready→active, branch
- 2026-12-12T02:28:48Z · body
- 2026-12-12T02:32:10Z · note: ui verification passed: 2 shots captured with clean console
- 2026-12-12T02:32:12Z · status active→review
- 2026-12-12T02:32:12Z · message_queued at 2026-12-12T02:32:12.224Z
- 2026-12-12T02:33:09Z · note: review pass 1: needs some work
- 2026-12-12T02:33:10Z · message_delivered: 1 message(s)
- 2026-12-12T02:33:10Z · status review→active
- 2026-12-12T02:35:56Z · body
- 2026-12-12T02:39:13Z · note: ui verification passed: 2 shots captured with clean console
- 2026-12-12T02:39:14Z · status active→review
- 2026-12-12T02:39:15Z · message_queued at 2026-12-12T02:39:15.153Z
- 2026-12-12T02:40:19Z · note: review pass 2: needs some work
- 2026-12-12T02:40:20Z · message_delivered: 1 message(s)
- 2026-12-12T02:40:20Z · status review→active
- 2026-12-12T02:43:43Z · body
- 2026-12-12T02:49:26Z · CTO nudge: held — handoff gate is running
- 2026-12-12T02:51:33Z · status active→review
- 2026-12-12T02:51:33Z · message_queued at 2026-12-12T02:51:33.954Z
- 2026-12-12T02:52:37Z · note: review pass 3: needs some work
- 2026-12-12T02:52:37Z · needs_input
- 2026-12-12T02:53:14Z · status review→active
- 2026-12-12T02:53:18Z · note: handoff requested (ui-review)
- 2026-12-12T03:09:49Z · note: ui verification passed: 2 shots captured with clean console
- 2026-12-12T03:09:49Z · message_queued at 2026-12-12T03:09:49.661Z
- 2026-12-12T03:09:49Z · handoff failed · ui-review handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1357.md
- 2026-12-12T03:09:49Z · message_delivered: 2 message(s)
- 2026-12-12T03:12:26Z · body
- 2026-12-12T03:17:11Z · body
- 2026-12-12T03:19:59Z · body
- 2026-12-12T03:21:50Z · status active→review
- 2026-12-12T03:23:52Z · message_queued at 2026-12-12T03:23:52.956Z
- 2026-12-12T03:23:53Z · note: review pass 4: needs some work
- 2026-12-12T03:23:53Z · needs_input
- 2026-12-12T03:23:54Z · needs_input
- 2026-12-12T03:23:56Z · message_delivered: 1 message(s)
- 2026-12-12T03:24:01Z · note: shots: failed — browser capture cancelled
- 2026-12-12T03:27:46Z · body
- 2026-12-12T03:29:36Z · message_queued at 2026-12-12T03:29:36.707Z
- 2026-12-12T03:40:15Z · status review→active
- 2026-12-12T03:40:17Z · note: handoff requested (ui-review)
- 2026-12-12T04:03:56Z · note: ui verification passed: 2 shots captured with clean console
- 2026-12-12T04:03:58Z · status active→review
- 2026-12-12T04:03:58Z · message_queued at 2026-12-12T04:03:58.571Z
- 2026-12-12T04:05:01Z · note: review pass 5: needs some work
- 2026-12-12T04:05:01Z · needs_input
- 2026-12-12T04:05:02Z · needs_input
- 2026-12-12T04:06:36Z · status review→active
- 2026-12-12T04:06:39Z · note: handoff requested (ui-review)
- 2026-12-12T04:28:59Z · note: ui verification failed: ui verification failed (1 issue(s)): [request] Failed to load resource: Error resolving “api.iconify.design”: Name or service not known (https://api.iconify.design/simple-icons/github.svg)
- 2026-12-12T04:29:00Z · message_queued at 2026-12-12T04:29:00.594Z
- 2026-12-12T04:29:01Z · handoff failed · ui-review handoff failed at verify · ui verification failed (1 issue(s)): [request] Failed to load resource: Error resolving “api.iconify.design”: Name or service not known (https://api.iconify.design/simple-icons/github.svg)
- 2026-12-12T04:29:04Z · message_delivered: 3 message(s)
- 2026-12-12T04:33:55Z · body
- 2026-12-12T04:39:39Z · note: handoff requested (cli)
- 2026-12-12T04:40:56Z · body
- 2026-12-12T04:45:41Z · status active→review
- 2026-12-12T04:49:01Z · note: review pass 6: needs some work
- 2026-12-12T04:49:03Z · needs_input
- 2026-12-12T04:49:05Z · needs_input
- 2026-12-12T04:49:11Z · note: shots: failed — browser capture cancelled
- 2026-12-12T04:49:12Z · handoff failed · task-file handoff failed at verify · ui verification failed: timed out waiting for the task's browser capture
- 2026-12-12T05:09:29Z · note: ui verification passed: 2 shots captured with clean console
- 2026-12-12T05:09:34Z · message_queued at 2026-12-12T05:09:34.599Z
- 2026-12-12T05:15:42Z · status review→active
- 2026-12-12T05:16:12Z · note: handoff requested (ui-review)
- 2026-12-12T05:41:36Z · note: ui verification passed: 2 shots captured with clean console
- 2026-12-12T05:41:39Z · message_queued at 2026-12-12T05:41:39.172Z
- 2026-12-12T05:41:39Z · handoff failed · ui-review handoff failed at review · Engineering report draft is missing: .repoos/engineering-report-drafts/1357.md
- 2026-12-12T05:41:40Z · message_delivered: 2 message(s)
- 2026-12-12T06:23:40Z · note: handoff requested (ui-review)
- 2026-12-12T06:47:20Z · note: ui verification passed: 2 shots captured with clean console
- 2026-12-12T06:47:22Z · status active→review
- 2026-12-12T06:47:23Z · message_queued at 2026-12-12T06:47:23.344Z
- 2026-12-12T06:48:14Z · note: review pass 7: good to go
- 2026-12-12T06:48:14Z · needs_input
- 2026-12-12T07:25:04Z · close-out gate completed in 1660s
- 2026-12-12T07:25:38Z · status done→done, release:success
- 2026-12-12T07:51:21Z · message_dropped: 1 queued message(s) discarded — task is done
