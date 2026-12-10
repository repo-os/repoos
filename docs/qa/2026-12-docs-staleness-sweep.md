# Docs staleness sweep, 2026-12-10 (#1333)

Only statements proven wrong against the code or `--help` were changed. No style
rewrites. Historical entries that describe another project, or a rejected
proposal in its own words, were left as written.

## What was checked

1. **`user-docs/cli.md` vs the CLI.** Every command in `src/cli/index.ts` was
   listed and each command's `--help` output compared with the page. Every flag
   in those help blocks was checked against the page; then each page section was
   checked against its own help block. Usage forms, subcommands and API paths in
   the control-plane table were checked against `src/commands/control-api.ts`
   and the neighbouring command modules.
2. **`AGENTS.md`.** Every backticked repo path under `src/`, `docs/`,
   `user-docs/`, `.githooks/` and `.github/` resolves; the only unresolved
   backticked paths are the gitignored runtime file `.repoos/budget-runtime.json`
   and the generic `inputs/stories` wording. The 23 cited task numbers each have a
   `work/<id>-*.md` file. The named symbols exist: `recordOneShotSession`,
   `setDotEnvSecret`, `MODEL_PROVIDERS`, `ensureWorktree`, `cmdMv`,
   `getConfigSchema`, `pressureGuard`, `runPrompt`, `mergeBranch`,
   `validateCandidate`. The `just serve-noauth` recipe, `docs/adr/0009-*` and
   `src/core/agents-md-size.test.ts` exist. The file is 28,026 bytes, under the
   30 KB limit enforced by that test.
3. **`docs/` and `user-docs/`.** Backticked repo paths across all 175 `docs/`
   pages and 35 `user-docs/` pages were resolved (210 files). About 60 named
   functions, config keys and env vars were grepped in `src/`. Fifteen pages
   were then spot-checked against the implementation around their named code:
   `close-out-pipeline`, `agent-workflow-rules`, `memory-pressure-guard`,
   `remote-validation`, `review-verification`, `previews`,
   `agent-run-operations`, `check-run-history`, `server-git-worker`,
   `task-dependencies`, `deploy-runner`, `shared-android-accounting`,
   `driver-notes`, `agent-debugging-and-incidents` and
   `agent-ui-and-preview-conventions`. Recent-change claims were checked
   against the retry/hand-off code and the hold predicate (`isHoldActive`,
   `taskCountsTowardEngineerCap`).
4. **Task numbers.** Every `#dddd` reference in `docs/` and `AGENTS.md` that
   names this repo's board was checked for a matching task file. Cross-repo
   references (Divot tasks in `review-verification.md`) and example ids
   (`#9999`) were excluded.

## Fixed

| File | Stale statement | Now |
| --- | --- | --- |
| `user-docs/cli.md` | `repoos tunnel` omitted `destroy` and `rename`, and `create` flags | listed, with `--port`, `--domain`, `--allow` / `--no-access` |
| `user-docs/cli.md` | `mv` refusal had no mention of `--force-not-merged` | documented, with a warning |
| `user-docs/cli.md` | `check` flags `--steps` and `--local-tests` missing | added to the example block |
| `user-docs/cli.md` | `serve` flags `--no-tailscale-https`, `--preview-overrides`, `--no-preview-overrides`, `--quiet` missing | added |
| `user-docs/cli.md` | `hold --by` missing; `dev --service` missing | added |
| `user-docs/cli.md` | `shot --env`, `--glob`, `--base` missing | added |
| `user-docs/cli.md` | `shot --task` missing | added |
| `user-docs/cli.md` | `bundle add --test` missing | added, described as the item's `- Test:` line |
| `user-docs/cli.md` | `uninstall` omitted `--yes` | added to the body (the heading is pinned by `easter-eggs-1026.test.ts`) |
| `user-docs/cli.md` | `handoff-status` states omitted `superseded` | added |
| `user-docs/cli.md` | no `deploy`, `reminder` or `split` sections | short sections added, pointing at their detail pages |
| `docs/debugging-check-failures.md` | `tests/helpers.ts`, `tests/setup/validate-injected-env.ts` | now under `src/ui-app/tests/` |
| `docs/releases.md` | `scripts/check-llms.ts` | `user-docs/scripts/check-llms.ts` |
| `docs/remote-validation.md` | ADR 0009 design said `[remoteEngineers]` keys "have Settings controls" although nothing reads that block | marked as planned controls |
| `docs/qa/2026-11-debug-logs.md` | test path `tests/debug-event-expand.test.ts` | `src/ui-app/tests/…` |
| `docs/qa/2026-11-releases-checks.md` | test path `tests/checks-page-default-tab.test.ts` | `src/ui-app/tests/…` |
| `docs/qa/2026-11-theme-contrast-qa.md` | `docs/contrast-audit-triage.md` | `docs/contrast-audit.md` (the rationale's home) |

## Left alone

- **Top-level help catalog.** `repoos deploy`, `repoos reminder`,
  `repoos split` and `repoos decisions` work and now have `cli.md` sections,
  but they are missing from the top-level `repoos --help` catalog in
  `src/cli/help.ts`. That is a help-catalog gap in code, not a stale doc
  statement, so no code change was made here.
- **Cross-project paths.** `docs/deploy-runner.md` and
  `docs/migrating-to-deploy-runner.md` name `scripts/auto-deploy.sh`,
  `deploy-phone.sh` and `publish-site.sh` in projects being migrated, not in
  this repo. `docs/macos-hub-snapshots.md` names a doc in Divot. The QA records
  for the Android Hub run `scripts/fixture-qa.ts` from `mobile/`, so those
  relative paths resolve there.
- **`docs/telegram-manager-service.md`** paths are relative to
  `telegram-manager/` and resolve there.
- **Historical records.** `docs/audits/2026-08-agent-skill-gap-audit.md`
  proposes a future `docs/agent-cli-compat.md` (the shipped page is
  `docs/agent-compatibility.md`); it is a dated recommendation, not a claim
  that the file exists. Dated QA records were only corrected where a command
  would now fail.
- **Task-number meaning.** Each cited `#dddd` file exists, but whether every
  one still describes the cited incident was not audited.
- **Semantic coverage.** Paths, symbols, config keys and the fifteen pages
  listed above were checked against code. The remaining prose in the largest
  reference pages (`configuration`, `remote-validation`) was not re-read line
  by line; a semantic audit of those is a separate job.
