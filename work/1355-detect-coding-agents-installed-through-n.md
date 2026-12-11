---
id: "1355"
title: Detect coding agents installed through nvm (and other Node version managers)
type: bug
status: done
priority: p2
area: core
merged_commit: a651c2277ee399a9ad6c18286e8aac770405b5db
assigned_to: ai
created_by: t@t
branch: feat/detect-coding-agents-installed-through-n
created_at: "2026-12-11T10:40:38Z"
updated_at: "2026-12-11T17:02:23Z"
last_close_out_gate_ms: 148550
last_close_out_gate_at: "2026-12-11T16:43:29.171Z"
review_passes: 2
review_rounds: 1
routing_switches: 1
last_check_failure: "repoos check at 2026-12-11T15:52:16.033Z: repoos check failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:33357/work) (http://127.0.0.1:33357/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:33357/work) (http://127.0.0.1:33357/work)"
dev_error_count: 1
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

## Shots
```json
[
{
"label": "Detected coding agents and installation paths",
"target": "default",
"route": "/agents?tab=detected",
"highlight": ".agent-tab-panel:has(.detect-updates-btn) .agent-desc"
}
]
```

## Activity

- 2026-12-11T10:40:38Z · created · t@t
- 2026-12-11T14:24:40Z · status inbox→ready
- 2026-12-11T14:24:43Z · status ready→active, branch
- 2026-12-11T15:08:16Z · agent exited with an error (codex) · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 11:58 PM.)
- 2026-12-11T15:08:16Z · engineer crash recovery: switched codex + gpt-6.1-terra → opencode + opencode-go/deepseek-v4.1-flash after 1/3 crashes in 30m · Codex hit a provider quota or rate limit. Wait for the provider limit to reset, then retry. (CLI: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase m…
- 2026-12-11T15:08:23Z · needs_input
- 2026-12-11T15:30:37Z · body
- 2026-12-11T15:33:07Z · message_queued at 2026-12-11T15:33:07.240Z
- 2026-12-11T15:33:10Z · message_delivered: 1 message(s)
- 2026-12-11T15:48:18Z · body
- 2026-12-11T15:52:12Z · note: ui verification failed: ui verification failed (2 issue(s)): [route] auto: matched src/ui-app/** · phone 390x844: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:33357/work) (http://127.0.0.1:33357/work); [route] auto: matched src/ui-app/** · desktop 1280x800: declared route / but the browser landed on /work (login or redirect?) (captured http://127.0.0.1:33357/work) (http://127.0.0.1:33357/work)
- 2026-12-11T15:52:12Z · message_queued at 2026-12-11T15:52:12.886Z
- 2026-12-11T15:52:15Z · message_delivered: 1 message(s)
- 2026-12-11T15:52:49Z · body
- 2026-12-11T16:04:26Z · body
- 2026-12-11T16:08:44Z · CTO nudge: held — handoff gate is running
- 2026-12-11T16:09:05Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-11T16:09:07Z · status active→review
- 2026-12-11T16:09:07Z · message_queued at 2026-12-11T16:09:07.294Z
- 2026-12-11T16:10:15Z · note: review pass 1: needs some work
- 2026-12-11T16:10:16Z · message_delivered: 1 message(s)
- 2026-12-11T16:10:16Z · status review→active
- 2026-12-11T16:10:18Z · CTO nudge: held — remote validation is running
- 2026-12-11T16:33:31Z · body
- 2026-12-11T16:38:23Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-11T16:38:24Z · status active→review
- 2026-12-11T16:38:24Z · message_queued at 2026-12-11T16:38:24.885Z
- 2026-12-11T16:40:39Z · note: review pass 2: good to go
- 2026-12-11T16:43:29Z · close-out gate completed in 149s
- 2026-12-11T16:43:50Z · status done→done, release:success
- 2026-12-11T17:02:23Z · message_dropped: 1 queued message(s) discarded — task is done
