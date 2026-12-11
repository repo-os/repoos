---
id: "1355"
title: Detect coding agents installed through nvm (and other Node version managers)
type: bug
status: active
needs_input: true
needs_input_reason: provider-failure
needs_input_detail: "Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 11:58 PM.)"
priority: p2
area: core
assigned_to: ai
created_by: t@t
branch: feat/detect-coding-agents-installed-through-n
created_at: "2026-12-11T10:40:38Z"
updated_at: "2026-12-11T15:08:16Z"
dev_error_count: 1
engineer_crash_log: "[{\"cli\":\"codex\",\"model\":\"gpt-6.1-terra\",\"at\":\"2026-12-11T15:08:16.920Z\",\"kind\":\"usage-limit\"}]"
engineer_failover: "{\"cli\":\"opencode\",\"model\":\"opencode-go/deepseek-v4.1-flash\"}"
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
- 2026-12-11T15:08:16Z · agent exited with an error (codex) · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 11:58 PM.)
- 2026-12-11T15:08:16Z · engineer crash recovery: switched codex + gpt-6.1-terra → opencode + opencode-go/deepseek-v4.1-flash after 1/3 crashes in 30m · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase m…
