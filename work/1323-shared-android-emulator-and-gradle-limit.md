---
id: "1323"
title: Shared Android emulator and Gradle limits for hosts that run several RepoOS projects
type: chore
status: done
priority: p2
area: [docs, infra]
merged_commit: f3b18a4dfe8b299e1d28bd1d0ae36369b33798c5
assigned_to: ai
created_by: t@t
branch: feat/shared-android-emulator-and-gradle-limit
cli_override: codex
model_override: gpt-6.1-terra
created_at: "2026-12-09T15:40:57Z"
updated_at: "2026-12-09T17:16:09Z"
last_close_out_gate_ms: 537304
last_close_out_gate_at: "2026-12-09T17:10:28.301Z"
review_passes: 1
last_check_failure: "repoos check at 2026-12-09T16:01:24.588Z: repoos check failed: ui verification failed (1 issue(s)): [request] Failed to load resource: Error resolving “api.iconify.design”: Name or service not known (https://api.iconify.design/simple-icons/github.svg)"
---
## Problem
On one host (bee) several RepoOS projects (JaiNotes, Tiao, tuk-driver, wifipic) build and test native Android apps at the same time. Each agent can start its own emulator and its own Gradle daemons. Memory and swap filled up (about 20 of 28 GB used, 4 GB swap full, 4 separate Gradle daemons of 1.4 to 3 GB each) and the headless emulator froze with 'System UI isn't responding'. RepoOS has no guidance telling agents or new projects how to share an emulator or keep Gradle in check, so every project rediscovers this.

## Desired UX
A short, findable piece of guidance that any RepoOS project with a native Android app (including RepoOS's own mobile app, see #0300) gets: (1) run at most one shared headless emulator per host, 2 GB RAM, reused across tasks and stopped when the check is done; (2) put host-wide Gradle limits in the user's ~/.gradle/gradle.properties (daemon idle timeout 10 minutes, 4 workers, Kotlin daemon 1 GB) instead of per project; (3) never start your own emulator when a shared one exists. Include the working reference setup from bee: a small wrapper script 'emu start|stop|status' (port 5590, -memory 2048, -read-only -no-snapshot -no-window -no-audio -gpu swiftshader_indirect, a lock so two starts cannot race) and the gradle.properties lines. Where it fits RepoOS's existing model, the resource pressure guard should count a running emulator as a heavy job, and repoos init / the AGENTS.md template for Android projects should point at this guidance.

## Acceptance criteria
- [ ] The `emu` script is run once on bee (start, status, stop, and two simultaneous starts to prove the lock) and works BEFORE it is documented as the recommended setup; record what you ran and saw
- [ ] A user-docs page (or a section of an existing mobile or previews page) explains the shared emulator and Gradle limits, with the reference script and properties
- [ ] docs/ records why (the freezes and memory numbers above) and links the page
- [ ] The AGENTS.md template that repoos init scaffolds (src/commands/init.ts) gets a one-to-two line rule for Android projects pointing at the guidance, with a test, and the repo's own AGENTS.md stays under its size limit
- [ ] Record in docs/ whether the pressure guard should treat a running emulator as a heavy job, and file a follow-up task for it. Do NOT change pressureGuard thresholds or behaviour in this task (AGENTS.md: use its verdict, don't invent gates)
- [ ] Mention #0300 (mobile testing for the native RepoOS Hub, not started yet) in the docs as a future adopter of this guidance. Nothing to coordinate now; do not edit #0300


## Notes for AI
Reference files live on host bee: ~/bin/emu, ~/.gradle/gradle.properties, ~/ANDROID-HOST-NOTES.md (read them over ssh bee, do not edit them from here). The emu script was written but not yet test-run: verify it works before documenting it as the recommended setup. Do not edit repoos.toml. Follow the AGENTS.md rule that project knowledge goes in docs/ and user-docs/.

## Out of scope
Changing other projects' repositories directly (each adopts the guidance through its own task), iOS simulators, physical phone installs.

## Activity

- 2026-12-09T15:40:57Z · created · t@t
- 2026-12-09T15:40:58Z · needs_input
- 2026-12-09T15:40:59Z · body: Problem (added 1, removed 1)
- 2026-12-09T15:41:01Z · body: Desired UX (added 1, removed 1)
- 2026-12-09T15:41:02Z · body: Acceptance criteria (added 5, removed 1)
- 2026-12-09T15:41:03Z · body: Out of scope (added)
- 2026-12-09T15:41:04Z · body: Notes for AI (added 1, removed 1)
- 2026-12-09T15:41:04Z · needs_input
- 2026-12-09T15:41:08Z · status inbox→ready
- 2026-12-09T15:46:38Z · body: Acceptance criteria (added 3, removed 2)
- 2026-12-09T15:46:39Z · area
- 2026-12-09T15:46:39Z · cli_override, model_override
- 2026-12-09T15:46:41Z · status ready→active, branch
- 2026-12-09T15:52:36Z · body
- 2026-12-09T15:57:14Z · CTO nudge: held — handoff gate is running
- 2026-12-09T16:01:20Z · note: ui verification failed: ui verification failed (1 issue(s)): [request] Failed to load resource: Error resolving “api.iconify.design”: Name or service not known (https://api.iconify.design/simple-icons/github.svg)
- 2026-12-09T16:01:21Z · message_queued at 2026-12-09T16:01:21.296Z
- 2026-12-09T16:01:24Z · message_delivered: 1 message(s)
- 2026-12-09T16:04:41Z · body
- 2026-12-09T16:07:14Z · CTO nudge: held — handoff gate is running
- 2026-12-09T16:11:43Z · note: ui verification passed: 2 shots captured with clean console
- 2026-12-09T16:11:59Z · status active→review
- 2026-12-09T16:11:59Z · message_queued at 2026-12-09T16:11:59.341Z
- 2026-12-09T16:12:54Z · note: review pass 1: good to go
- 2026-12-09T16:43:56Z · close-out gate completed in 255s
- 2026-12-09T17:10:28Z · close-out gate completed in 537s
- 2026-12-09T17:13:24Z · status done→done, release:success
- 2026-12-09T17:16:09Z · message_dropped: 1 queued message(s) discarded — task is done
