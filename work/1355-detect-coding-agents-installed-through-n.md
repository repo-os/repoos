---
id: "1355"
title: Detect coding agents installed through nvm (and other Node version managers)
type: bug
status: review
priority: p2
area: core
assigned_to: ai
created_by: t@t
branch: feat/detect-coding-agents-installed-through-n
created_at: "2026-12-11T10:40:38Z"
updated_at: "2026-12-11T16:09:07Z"
---
## Problem

RepoOS suggests installing agents with npm (e.g. `npm i -g @github/copilot`). When npm comes from nvm, the binary lands in `~/.nvm/versions/node/<version>/bin`, which only interactive shells add to PATH. A server started by launchd or systemd never sees it, so the agent shows as not installed.

Seen 2026-12-11 on the Mac mini: Copilot CLI 1.0.124 was installed and logged in, but squire's server didn't detect it. A wrapper script in `~/.local/bin` that prepends the nvm bin dir to PATH fixed it.

## Desired UX

An agent installed with the suggested command is found. If RepoOS can only see it outside the server's PATH, it says where it is and how to fix it, rather than "not installed".

## Acceptance criteria

- Detection also looks in nvm, fnm, volta, mise and npm-prefix bin directories when a binary isn't on PATH.
- A found agent actually runs when started: its own bin dir (with the matching `node`) is on the child's PATH.
- With several Node versions installed, the newest one that has the binary is used.
- Tests use a fake home directory with an nvm layout.

## Notes for AI

Detection lives in `src/core/detect.ts`; agent spawning must resolve the same path.

## Activity

- 2026-12-11T10:40:38Z · created · t@t
- 2026-12-11T14:24:40Z · status inbox→ready
- 2026-12-11T14:24:43Z · status ready→active, branch
- 2026-12-11T16:09:07Z · status active→review
