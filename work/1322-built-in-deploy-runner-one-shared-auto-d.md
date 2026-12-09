---
id: "1322"
title: "Built-in deploy runner: one shared auto-deploy for phone, dev channel and Cloudflare targets"
type: feature
status: active
needs_input: true
needs_input_reason: watchdog-stuck
needs_input_detail: "3 automatic resume(s) in this active episode did not produce a handoff — the engineer keeps ending its turn without one. Review the transcript and resume it manually; if the conversation is poisoned, reset it with `repoos start 1322 --fresh`."
debug_tldr: "The engineer keeps exiting cleanly without requesting handoff after 3 auto-resumes — review the transcript and resume manually, or reset the conversation with `repoos start 1322 --fresh`."
debug_tldr_at: "2026-12-09T17:40:25Z"
debug_tldr_key: "watchdog-stuck|3 automatic resume(s) in this active episode did not produce a handoff — the engineer keeps ending its turn without one. Review the transcript and resume it manually; if the conversation is poisoned, reset it with `repoos start 1322 --fresh`."
priority: p2
area: [server, core]
assigned_to: ai
created_by: t@t
branch: feat/built-in-deploy-runner-one-shared-auto-d
cli_override: codex
model_override: gpt-6.1-terra
created_at: "2026-12-09T13:15:26Z"
updated_at: "2026-12-09T17:40:25Z"
handoff_signal_retry_count: 2
engineer_stall_resume_log: "[{\"at\":\"2026-12-09T17:22:05.737Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-12-09T17:28:02.481Z\",\"reason\":\"clean-exit-without-handoff\"},{\"at\":\"2026-12-09T17:34:02.659Z\",\"reason\":\"clean-exit-without-handoff\"}]"
---
## Problem
RepoOS only describes deployments (`[[deployments]]` rows are labels and links). The real deploy work lives in each project's own `scripts/auto-deploy.sh`: Tiao, tuk-driver and wifipic each carry a copy. A bug fixed in one is not fixed in the others. Example (2026-12-09): the deploy lock was opened on file descriptor 9, a background adb server inherited it and held it, so all later deploys waited forever and about 58 queued runs piled up (Tiao #0204 fixes Tiao's copy; tuk-driver and wifipic have the same pattern). Cloudflare site publishing and app-download publishing are likewise hand-rolled per project.

## Desired behavior
RepoOS ships one deploy runner that every project uses, fixed and updated in one place. Not a plugin ecosystem: built-in target types, configured per project in `repoos.toml`.
- `repoos deploy <target>` and a hook installer that replaces project-specific git hooks.
- Built-in target types, first version limited to what Tiao does today: Android phone over adb, a dev update channel, a Cloudflare Worker or static site, and an app download page (`version.json` plus latest APK).
- The runner owns the shared plumbing: a lock that child processes (adb, gradle daemons) cannot inherit, newest-main-wins queue coalescing with a cap and timeout, last-deployed markers per target, logs, and a clear "waiting for lock for N minutes" status.
- Each project's `repoos.toml` supplies only what differs: build command, package ids, phone address source, token and secret locations, site paths. Secrets never go in config (see `docs/api-keys.md` and the project-secrets rule in AGENTS.md).
- Deploy state shows on the existing Deployments page.
- Keep the first version small. Add target types only when a second project needs them.

## Acceptance criteria
- A short design doc in `docs/` covering config shape, the lock design, the queue, markers, and how releases and the Cloudflare publish step share one model.
- The runner reproduces Tiao's current auto-deploy behavior end to end (phone install, dev channel, site) with tests, including a regression test that a background adb server started during a deploy never holds the lock.
- A migration note for moving a project from its own `auto-deploy.sh` to the runner. Migrating Tiao, tuk-driver and wifipic are separate follow-up tasks; do not change another project's board or scripts in this task.
- Docs under `user-docs/` for how a user configures a target.

## Notes for AI
Use Tiao's `scripts/auto-deploy.sh` (as fixed by Tiao #0204) as the reference, plus `scripts/deploy-phone.sh` and `scripts/publish-dev.sh`/`publish-site.sh` in the Tiao repo at `~/code/nick/tiao` on host bee for behavior. Never run adb against Nick's physical phone while developing; use fakes. Zero runtime dependencies stays a hard rule. Follow the "Every user-facing `repoos.toml` feature setting needs a Settings UI control" rule or document the exemption.

## Activity

- 2026-12-09T13:15:26Z · created · t@t
- 2026-12-09T17:02:34Z · cli_override, model_override
- 2026-12-09T17:02:47Z · status inbox→ready
- 2026-12-09T17:02:53Z · status ready→active, branch
- 2026-12-09T17:05:08Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1322 remains **active and incomplete**. I inspected the existing deployment and release paths and the Tiao reference scripts, including the #0204 fix on its task branch. I did not implement the runner or run the scoped check, so I ha… · stderr: Reading additional input from stdin...
- 2026-12-09T17:11:00Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The runner is still incomplete. I rechecked the worktree and the existing lock and deployment code; there are no implementation changes to hand off, and I have not run the required check. I cannot honestly emit the handoff signal: doing so… · stderr: Reading additional input from stdin...
- 2026-12-09T17:16:59Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The task remains **incomplete**, so I have not emitted the handoff signal or run the scoped check. No runner, CLI command, hook, or deployment UI has been implemented. I added [design notes](/Users/nick/code/nick/repoos-worktrees/feat/buil… · stderr: Reading additional input from stdin...
- 2026-12-09T17:22:05Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 1/3
- 2026-12-09T17:22:57Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1322 remains active and is **not ready for handoff**. The deploy runner, CLI, target integrations, deployment status, tests, and user documentation are still incomplete. I verified the Tiao reference behavior and retained the existin… · stderr: Reading additional input from stdin...
- 2026-12-09T17:28:02Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 2/3
- 2026-12-09T17:28:56Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1322 remains **incomplete and active**. The existing [design draft](/Users/nick/code/nick/repoos-worktrees/feat/built-in-deploy-runner-one-shared-auto-d/docs/deploy-runner-design-draft.md) records the reference behavior and safety re… · stderr: Reading additional input from stdin...
- 2026-12-09T17:34:02Z · watchdog: auto-resumed engineer after a clean exit without a handoff · resume 3/3
- 2026-12-09T17:35:02Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Task #1322 remains incomplete and active. I reviewed the existing design draft and the Tiao reference scripts, including the fixed lock implementation, and expanded the draft with phone deployment and Cloudflare asset-preservation requirem… · stderr: Reading additional input from stdin...
- 2026-12-09T17:40:16Z · watchdog: escalated to needs_input · 3 automatic resume(s) in this active episode produced no handoff
