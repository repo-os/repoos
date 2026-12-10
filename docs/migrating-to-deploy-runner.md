# Migrating from `scripts/auto-deploy.sh`

Use this when replacing a per-project auto-deploy script (Tiao, tuk-driver, wifipic) with
the RepoOS built-in runner. **Do not** delete the old script until the runner has shipped
at least one successful phone + dev + site cycle on that project.

## 1. Map behavior to targets

| Old step | Runner target type | Notes |
| --- | --- | --- |
| `deploy-phone.sh` | `android-phone` | Same adb install/launch sequence; address file + port scan |
| `publish-dev.sh` | `dev-channel` | Token file/env; preserves public downloads via `publicCacheDir` |
| `publish-site.sh` / wrangler | `cloudflare-site` or `app-download` | Stage + `publishCommand` |

Copy `buildCommand`, `apk`, package id, activity, and publish commands into `repoos.toml`
(see [deploy-runner.md](deploy-runner.md)).

## 2. State and markers

Old scripts often wrote `last-deployed` / `last-dev-published` files. The runner uses
`.repoos/deploy/markers/<target>.json`. On first cutover you may leave old marker files in
place; the runner only reads its own markers. Optionally copy SHAs into new markers once
to avoid an unnecessary rebuild.

## 3. Install the hook

```bash
repoos deploy hooks install
```

If the project already sets `core.hooksPath`, merge the `reference-transaction` hook
manually — the installer **does not** overwrite a non-empty hooks path.

Compare with the old hook (usually `scripts/git-hooks/reference-transaction`): both fire
on `committed` and background the deploy. Disable the old hook path before enabling the
new one to avoid double deploys.

## 4. Verify before removing the old script

```bash
repoos deploy --background   # or foreground: repoos deploy
tail -f .repoos/deploy/deploy.log
```

Confirm phone install (or expected failure when offline), dev channel publish, and site
publish independently. Missing dev token should **skip** dev only, matching Tiao.

## 5. Turn off the legacy entry point

- Remove or stop calling `scripts/auto-deploy.sh` from hooks.
- Keep project-specific `publish-*.sh` until their logic is fully expressed via
  `stageSiteCommand` / `publishCommand` in config.

Project board migrations (Tiao, tuk-driver, wifipic) are **separate tasks** — this repo
only ships the runner.