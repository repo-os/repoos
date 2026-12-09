# Deploy targets (built-in runner)

The built-in deploy runner is opt-in. Add `[deploy]` and `[[deploy.targets]]` to
`repoos.toml`, then use `repoos deploy` or install the git hook.

## Enable the runner

```toml
[deploy]
enabled = true
branch = "main"
buildCommand = "./gradlew --quiet assembleDebug"
apk = "app/build/outputs/apk/debug/app-debug.apk"
```

`buildCommand` runs once per deploy inside a detached worktree (default
`.repoos/deploy-tree`), so your main checkout stays untouched.

## Target types

### `android-phone`

Installs a debug APK over wireless adb and launches the app.

Required: `packageId`, `activity`. Optional: `addressFile`, `defaultIp`, `scanFrom`,
`scanTo`.

### `dev-channel`

Publishes `latest.apk` and `latest.json` on a private URL path. Requires
`publishCommand` (usually your existing wrangler/deploy script with `--skip-stage`).

Token: set `tokenEnv` or `tokenFile` — never put the token in TOML. If no token is
configured, the dev target is **skipped** (phone deploy still runs).

Use `stageSiteCommand` and `publicCacheDir` so public download files are preserved
across dev publishes (same behavior as Tiao’s `publish-dev.sh`).

### `cloudflare-site`

Stages and publishes a static site or Worker asset bundle via `publishCommand`.

### `app-download`

Copies the APK and a small `version.json` into a download directory, then runs
`publishCommand`. Optional `downloadPath` (default `downloads`).

## Commands

```bash
repoos deploy              # all targets
repoos deploy phone        # one target
repoos deploy hooks install
```

Environment:

- `REPOOS_AUTODEPLOY=0` — skip hook-fired deploys.
- `git config repoos.autodeploy false` — persistent hook disable.

## Deployments page

When the runner is enabled, the Deployments page shows **Auto deploy** status: last
successful commit per target, waiting-for-lock time, and run messages. Git `[[deployments]]`
rows (push-to-origin) are separate and can stay as-is.

Full design: [deploy-runner.md](/docs/deploy-runner.html) in the maintainer docs.