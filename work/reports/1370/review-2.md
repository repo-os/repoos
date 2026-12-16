---
task: "1370"
pass: 2
at: "2026-12-16T13:31:17.968Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/move-a-repoos-project-to-another-host-do
state: ok
tree_identity: "25604693c:"
---
## Verdict
needs some work — macOS rsync rejects `.env` mode, restore failures are hidden, idle guard races, and rehearsal lacks a held task.

## Relevance
still relevant — moving off the overloaded Mac still needs a safe path; the command and guide are not yet safe or verified.

## Evidence
Round-2 report matches source tree `25604693`; round-one path, port, quoting, PATH, help and stop-ordering findings are fixed. Shots are correctly skipped for this CLI/docs diff. The report admits the two-host rehearsal was not run, and no held human task exists for it.

## Bugs
- **Class: platform rsync option incompatibility** — `src/commands/move.ts` copies `.env` with `rsync --chmod=F600`; macOS bundled openrsync rejects this (`rsync: --chmod=F600: invalid argument`, verified with `/usr/bin/rsync`), so preparation fails on the Mac source.
- **Class: recovery error handling** — `restoreSource()` ignores `startService()` failures on every post-stop failure path in `src/commands/move.ts`; messages still claim the source was restored, potentially leaving both hosts down silently.
- **Class: task-idle guard race** — `src/commands/move.ts` checks busy tasks only before the long clone/`.env` phase while the source server stays live, and never re-checks after stopping it; tasks can start mid-migration. Rollback similarly checks idleness before a separate stop call.
- **Class: missing acceptance rehearsal** — the required two-host Tailscale verification was neither performed nor filed as a held human task.
- **Class: documentation contract mismatch** — `user-docs/cli.md` says move "never deletes or stops the source" then says it stops it; `user-docs/moving-a-project.md` says the command prints disk space and relies on `ss` with manual fallback, but the code prints no disk figure and fails closed unless `ss` or `lsof` exists.
- **Class: destination preflight dependency** — preflight checks `bun`, `git`, `rsync` but not `repoos`, which is required later for install/health/rollback; failure is discovered only after clone, secret copy, and source stop.

No further findings of this class were found after grepping: `src/commands/move.ts`, `src/cli/help.ts`, `src/cli/index.ts`, `src/core/config.ts`, `src/core/service-manager.ts`, `src/core/tailnet-servers.ts`, `user-docs/cli.md`, `user-docs/moving-a-project.md`, `user-docs/index.md`, `src/ui-app/tests/move-command.test.ts`.

## Edge cases
Rollback stops the destination before confirming the source service exists. Destination `servePort` pinning leaves `repoos.toml` dirty without telling the operator to commit it.

## Suggestions
Add a real-rsync/macOS mode test, restore-failure tests, a post-stop idle re-check, and link the guide into the docs navigation.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

