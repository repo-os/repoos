---
task: "1370"
pass: 1
at: "2026-12-16T12:53:31.833Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/move-a-repoos-project-to-another-host-do
state: ok
tree_identity: "1c3a71010:"
---
## Verdict
needs some work — State copy, port resolution, remote quoting/PATH defects; required two-host rehearsal is missing.

## Relevance
still relevant — There is still no supported migration path, and moving off the overloaded host onto the new Tailscale machine remains the premise.

## Evidence
Round-1 report matches source tree `3f0c165ef`; shots are correctly skipped for a docs/CLI-only diff. The report admits the required scratch-project move between two Tailscale hosts was not performed, and no held human task for that rehearsal was filed.

## Bugs
- **Class: configured-layout state transfer** — `src/commands/move.ts` copies root `.attachments`, which does not exist in the standard layout; task attachments live under `<workDir>/.attachments` and inputs under `<inputsDir>/.attachments`, so screenshots and input files are silently omitted despite the guide claiming they travel. The same hard-coded-root pattern copies `.repoos` instead of `config.cacheDir`.
- **Class: destination port identity** — `src/commands/move.ts` checks and reports `resolveServePort(sourceRoot, config)`. Without a pinned `servePort`, `deriveServePort` hashes the checkout path, so the destination binds a different port; preflight checks the wrong port and the success URL is wrong.
- **Class: remote command quoting** — `src/commands/move.ts` interpolates `remotePath`, `branch`, and `origin` into double-quoted SSH commands using `JSON.stringify`. `$()`, backticks, and `$VAR` still expand inside double quotes; every instance (rollback, preflight, rmdir, clone, setup) needs a real shell-quoting helper, plus `--` before the SSH destination.
- **Class: non-interactive SSH environment** — `src/commands/move.ts` invokes bare `repoos` over SSH without adding the known install paths (`REMOTE_PATH_PREFIX` in `src/core/tailnet-servers.ts`). CLIs in `~/.bun/bin` or `~/.local/bin` work interactively but fail preflight/setup.
- **Class: CLI help contract mismatch** — `src/cli/help.ts` advertises `move rollback <user@host>`, while the parser requires `user@host:/destination/path` and rejects the documented form.

No further findings of this class were found after grepping: `src/commands/move.ts`, `src/commands/service.ts`, `src/core/config.ts`, `src/core/tailnet-servers.ts`, `src/cli/help.ts`, `user-docs/moving-a-project.md`, `user-docs/cli.md`.

## Edge cases
- Disk preflight only prints `df`; insufficient space does not fail.
- `refuseBusyTasks` runs before the rollback branch, so active source tasks can block rollback, while destination tasks are never checked.
- Destination starts while the source service still serves; overlapping writes can diverge, and live `.repoos` copying is not a snapshot.

## Suggestions
- Add tests with stubbed SSH/rsync covering refusal, paths, quoting, port choice, and failure ordering; none were added for this command.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

