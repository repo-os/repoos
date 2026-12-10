---
id: "1340"
title: "Codex 0.175 engineer turns fail under RepoOS: code-mode host BrokenPipe on every command"
type: bug
status: inbox
needs_input: true
needs_input_reason: underspecified
needs_input_detail: "missing sections: Notes for AI"
priority: p1
area: core
assigned_to: ai
created_by: t@t
branch: ""
created_at: "2026-12-10T15:35:15Z"
updated_at: "2026-12-10T15:35:30Z"
---
## Problem

On the squire project (nick@mini, macOS, RepoOS 0.5.100) Codex CLI 0.175.0 (Homebrew, upgraded from 0.167.0 on 2026-12-10) fails on its very first tool call in every RepoOS engineer turn:

`ERROR codex_core::tools::router: error=gRPC code-mode session opening failed: code: 'The service is currently unavailable', message: "code-mode host transport failed" ... BrokenPipe`

The agent then ends its turn with "blocked: command runner fails even for pwd", and the task stays active without a handoff. Seen on squire #0003 (twice) and #0004.

`repoos doctor --probe codex --yes` passed 8/8 seams on the same binary, so the probe does not exercise tool execution.

The same binary works outside RepoOS: plain `codex exec`, with RepoOS's flags (`--json --dangerously-bypass-approvals-and-sandbox`), two sessions concurrently, and detached from the SSH session (nohup) all run shell commands fine. So something about how RepoOS spawns codex (env, stdin handling, process group) breaks the `code_mode_host` feature (stable, on by default in 0.175).

Workaround applied on mini: `[features] code_mode_host = false` in `~/.codex/config.toml`.

## Acceptance criteria

- [ ] Reproduce: codex 0.175 under a RepoOS engineer turn fails with the error above.
- [ ] Find which spawn difference breaks it, and fix the spawn (or pass `-c features.code_mode_host=false` with a comment and a test), so codex 0.175+ runs tools under RepoOS without the user editing their codex config.
- [ ] The codex compatibility probe runs at least one real shell tool call, so it catches this class of failure.
- [ ] Record 0.175 in `src/core/agent-compatibility.json` only once it actually works.

## Notes for AI
Codex args are built in src/server/agents.ts (CODEX_ENGINEERING_ARGS ~line 3492) and the contract probe in src/core/agent-contract.ts (~line 1336). Compare the env and stdin RepoOS gives the child with a plain shell run; the stderr line 'Reading additional input from stdin...' appears in both. Repro host: ssh mini (user nick), project ~/code/squire; remove the code_mode_host workaround from ~/.codex/config.toml only on a scratch copy of CODEX_HOME, never the live one.

## Activity

- 2026-12-10T15:35:15Z · created · t@t
- 2026-12-10T15:35:16Z · needs_input
- 2026-12-10T15:35:30Z · body: Notes for AI (added)
