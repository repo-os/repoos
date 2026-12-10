# Docs staleness sweep, 2026-12-10 (#1333)

Only statements proven wrong against the code or `--help` were changed. No style rewrites.

## What was checked

1. **`user-docs/cli.md` vs `repoos --help`.** Every top-level command is named in the page. Each command's `--help` flags were then compared with the page.
2. **`AGENTS.md`.** Every backticked `src/`, `docs/`, `user-docs/`, `.githooks/` path exists. The named symbols exist: `recordOneShotSession`, `setDotEnvSecret`, `MODEL_PROVIDERS`, `ensureWorktree`, `cmdMv`, `getConfigSchema`, `pressureGuard`. The `just serve-noauth` recipe exists. The cited task numbers (#0151 … #1076) all have task files. The file is 28,026 bytes, under the 30 KB limit.
3. **`docs/`.** Every backticked `src/…`, `scripts/…` and `tests/…` path across all of `docs/` was resolved. About 60 backticked function names were grepped in `src/`. The `hold`, `unhold`, `--force` and `--start` rules in AGENTS.md match the CLI help.

## Fixed

| File | Stale statement | Now |
| --- | --- | --- |
| `user-docs/cli.md` | `repoos tunnel` subcommands omitted `destroy` and `rename`, and `create` flags | listed, with `--port`, `--domain`, `--allow` / `--no-access` |
| `user-docs/cli.md` | `mv` refusal had no mention of `--force-not-merged` | documented, with a warning |
| `user-docs/cli.md` | `check` flags `--steps` and `--local-tests` missing | added to the example block |
| `user-docs/cli.md` | `serve` flags `--no-tailscale-https`, `--preview-overrides`, `--no-preview-overrides`, `--quiet` missing | added |
| `user-docs/cli.md` | `hold --by` missing; `dev --service` missing | added |
| `user-docs/cli.md` | `shot --env`, `--glob`, `--base` missing | added |
| `user-docs/cli.md` | `handoff-status` states omitted `superseded` | added |
| `docs/debugging-check-failures.md` | `tests/helpers.ts`, `tests/setup/validate-injected-env.ts` | now under `src/ui-app/tests/` |
| `docs/releases.md` | `scripts/check-llms.ts` | `user-docs/scripts/check-llms.ts` |

## Left alone

- `docs/deploy-runner.md` and `docs/migrating-to-deploy-runner.md` name `scripts/auto-deploy.sh`, `deploy-phone.sh` and `publish-site.sh`. These are scripts in *other* projects being migrated, so they are not stale.
- `docs/telegram-manager-service.md` paths are relative to `telegram-manager/` and resolve there.
- The task numbers in AGENTS.md are loose pointers. Each file exists, but whether each one still describes the cited incident was not audited.
- Only path and symbol existence was verified for `docs/`, not that prose around each symbol is still accurate. A semantic pass over the largest `docs/` pages (close-out pipeline, agent workflow rules) is a candidate follow-up and was not filed as too big for this task.
