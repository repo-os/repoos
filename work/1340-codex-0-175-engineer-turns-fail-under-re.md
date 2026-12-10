---
id: "1340"
title: "Codex 0.175 engineer turns fail under RepoOS: code-mode host BrokenPipe on every command"
type: bug
status: done
priority: p2
area: core
merged_commit: 5f9666789f6540b6e82436a7ea56c8302fdb6dff
assigned_to: ai
created_by: t@t
branch: feat/codex-0-175-engineer-turns-fail-under-re
cli_override: codex
model_override: gpt-6.1-terra
created_at: "2026-12-10T15:35:15Z"
updated_at: "2026-12-10T21:19:06Z"
last_close_out_gate_ms: 870559
last_close_out_gate_at: "2026-12-10T21:08:59.416Z"
review_passes: 1
handoff_signal_retry_count: 1
---
## Problem

On the squire project (nick@mini, macOS, RepoOS 0.5.100) Codex CLI 0.175.0 (Homebrew, upgraded from 0.167.0 on 2026-12-10) fails on its very first tool call in every RepoOS engineer turn:

`ERROR codex_core::tools::router: error=gRPC code-mode session opening failed: code: 'The service is currently unavailable', message: "code-mode host transport failed" ... BrokenPipe`

The agent then ends its turn with "blocked: command runner fails even for pwd", and the task stays active without a handoff. Seen on squire #0003 (twice) and #0004.

`repoos doctor --probe codex --yes` passed 8/8 seams on the same binary, so the probe does not exercise tool execution.

The same binary works outside RepoOS: plain `codex exec`, with RepoOS's flags (`--json --dangerously-bypass-approvals-and-sandbox`), two sessions concurrently, and detached from the SSH session (nohup) all run shell commands fine. So something about how RepoOS spawns codex (env, stdin handling, process group) breaks the `code_mode_host` feature (stable, on by default in 0.175).

Workaround applied on mini: `[features] code_mode_host = false` in `~/.codex/config.toml`.

## Acceptance criteria
- [ ] `repoos doctor` warns when the codex code-mode host on PATH does not match the codex binary, or two codex installs are on PATH.
- [ ] The codex compatibility probe runs at least one real shell tool call, so it catches this class of failure.
- [ ] 0.175 is not recorded in `src/core/agent-compatibility.json` until verified live (split to #1343).


## Notes for AI
Codex args are built in src/server/agents.ts (CODEX_ENGINEERING_ARGS ~line 3492) and the contract probe in src/core/agent-contract.ts (~line 1336). Compare the env and stdin RepoOS gives the child with a plain shell run; the stderr line 'Reading additional input from stdin...' appears in both. Repro host: ssh mini (user nick), project ~/code/squire; remove the code_mode_host workaround from ~/.codex/config.toml only on a scratch copy of CODEX_HOME, never the live one.

## Root cause (found 2026-12-11)
Not a RepoOS spawn bug as first thought: mini had TWO codex installs: Homebrew codex 0.175 in /opt/homebrew/bin, and an older standalone codex 0.167 whose symlinks (codex, codex-code-mode-host) were in ~/.local/bin. Homebrew does not link codex-code-mode-host into /opt/homebrew/bin, so codex 0.175 found the host binary by PATH. The RepoOS server's PATH contains ~/.local/bin (an interactive ssh shell did not), so under RepoOS codex 0.175 talked to the 0.167 host and the transport broke. Fixed on mini by moving the stale links aside. Remaining RepoOS work: doctor should warn when the code-mode host on PATH does not match the codex binary's own version (or when two codex installs are on PATH), and the probe should run a real tool call. Lower priority now.

## Activity

- 2026-12-10T15:35:15Z · created · t@t
- 2026-12-10T15:35:16Z · needs_input
- 2026-12-10T15:35:30Z · body: Notes for AI (added)
- 2026-12-10T15:35:30Z · needs_input
- 2026-12-10T16:14:12Z · body: Root cause (found 2026-12-11) (added)
- 2026-12-10T16:14:13Z · priority
- 2026-12-10T19:54:25Z · status inbox→ready
- 2026-12-10T19:54:27Z · cli_override, model_override
- 2026-12-10T19:54:29Z · status ready→active, branch
- 2026-12-10T20:10:54Z · body
- 2026-12-10T20:15:56Z · note: Live Codex 0.175 reproduction and certification were not performed in this session; this environment has Codex 0.160. Please split the remaining host-dependent verification into a held human task before treating 0.175 as certified.
- 2026-12-10T20:15:58Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: Implemented the Codex PATH warning and a compatibility probe that requires a successful shell command event. The scoped `repoos check` passed, including remote tests, local guards, and UI smoke. Codex 0.175 reproduction and certification r… · stderr: Reading additional input from stdin...
- 2026-12-10T20:21:32Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The worktree is clean and the scoped check passed in the previous turn. The engineering report draft is present. The task is **not fully complete**: live Codex 0.175 reproduction and certification remain unverified, and this environment ha… · stderr: (empty)
- 2026-12-10T20:24:15Z · body: Acceptance criteria (added 2, removed 3)
- 2026-12-10T20:24:16Z · message_queued at 2026-12-10T20:24:16.214Z
- 2026-12-10T20:24:24Z · handoff_deferred: 1 queued message(s) must be read before review
- 2026-12-10T20:24:24Z · message_queued at 2026-12-10T20:24:24.677Z
- 2026-12-10T20:24:25Z · ↻ resuming engineer to read queued message
- 2026-12-10T20:24:25Z · engineer turn ended without a handoff: the turn exited cleanly and did not request review · reason: exited with code 0 · last assistant: The worktree is clean and the scoped check passed in the previous turn. The engineering report draft is present. The task is **not fully complete**: live Codex 0.175 reproduction and certification remain unverified, and this environment ha… · stderr: (empty)
- 2026-12-10T20:24:26Z · message_delivered: 2 message(s)
- 2026-12-10T20:26:50Z · CTO nudge: held — handoff gate is running
- 2026-12-10T20:41:48Z · status active→review
- 2026-12-10T20:41:48Z · message_queued at 2026-12-10T20:41:48.889Z
- 2026-12-10T20:41:49Z · note: shots: skipped — Docs site skipped: no docs shot declared
- 2026-12-10T20:42:39Z · note: review pass 1: good to go
- 2026-12-10T21:08:59Z · close-out gate completed in 871s
- 2026-12-10T21:10:55Z · status done→done, release:success
- 2026-12-10T21:19:06Z · message_dropped: 1 queued message(s) discarded — task is done
