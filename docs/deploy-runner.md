# Built-in deploy runner (#1322)

RepoOS ships one **deploy runner** so projects stop copying `scripts/auto-deploy.sh`.
The runner owns shared plumbing; each repo declares only what differs in `repoos.toml`.

## Configuration (`[deploy]` / `[[deploy.targets]]`)

```toml
[deploy]
enabled = true
branch = "main"
worktree = ".repoos/deploy-tree"
stateDir = ".repoos/deploy"
buildCommand = "./gradlew --quiet assembleDebug"
apk = "app/build/outputs/apk/debug/app-debug.apk"
lockWaitSeconds = 900
lockNoticeSeconds = 180

[[deploy.targets]]
name = "phone"
type = "android-phone"
packageId = "example.dev"
activity = ".MainActivity"
addressFile = "~/.config/example/phone"
defaultIp = "100.0.0.0"
scanFrom = 30000
scanTo = 49999

[[deploy.targets]]
name = "dev"
type = "dev-channel"
tokenFile = "config/dev-update.token"
stageSiteCommand = "./scripts/publish-site.sh --stage-only"
publishCommand = "./scripts/deploy-site.sh --production --yes --skip-stage"
publicCacheDir = "~/.cache/example/public-stage"

[[deploy.targets]]
name = "site"
type = "cloudflare-site"
stageSiteCommand = "./scripts/publish-site.sh --stage-only"
publishCommand = "./scripts/deploy-site.sh --production --yes --skip-stage"
```

Target types (v1): `android-phone`, `dev-channel`, `cloudflare-site`, `app-download`.

Secrets (dev-channel tokens, Cloudflare credentials) stay **out of TOML** — env vars,
project secret files, or wrangler’s own config. Logs redact token values.

**Settings UI:** deploy runner keys are **TOML-only** for now (same class as
`telegram.provisioningUrl`): project-specific shell commands and paths are edited in
`repoos.toml` until a dedicated Settings editor exists.

## Lock design

Tiao’s `flock` on file descriptor 9 leaked to long-lived `adb` children (#0204). The
shared runner uses the existing **`mkdir` slot lock** (`acquireCrossProcessSlot` in
`src/core/cross-process-slots.ts`): one slot under `<stateDir>/slots`, heartbeat
files, stale recovery without a held descriptor children can inherit. While waiting,
status reports **“waiting for deploy lock — Ns”** (see Deployments page and
`status.json`).

## Queue

Concurrent hook/CLI invocations serialize on the slot. Each waiter re-reads `main` after
acquiring the lock so only the **newest** commit is built. `deploy.queueCap` (default **32**)
limits how many processes may wait on the lock; when the wait list is already at the cap, a
new run logs **deploy queue full** and exits without joining the queue (hooks stay
successful). `lockWaitSeconds` bounds wait time for runs that do queue; exceeded waits fail
without starting a partial build.

## Markers

Per-target success is stored under `<stateDir>/markers/` (hashed filenames). A failed
phone install does not advance the phone marker; a successful dev publish does not
erase phone state. Malformed marker files are ignored (fail closed).

## Releases and Cloudflare publish

`dev-channel` and `app-download` / `cloudflare-site` share one **staging model**: restore
the last public asset set from `publicCacheDir`, add private or download paths, then run
`publishCommand` once. Publication is serialized by the repo-wide lock so concurrent
publishes cannot delete each other’s assets.

## CLI and hook

- `repoos deploy [target]` — run all targets or one named target.
- `repoos deploy hooks install` — install `scripts/git-hooks/reference-transaction`
  and set `core.hooksPath` when unset (does not clobber an existing hooks path).
- Hook runs `repoos deploy --background` when `[deploy].branch` moves.

Disable per command: `REPOOS_AUTODEPLOY=0` or `git config repoos.autodeploy false`.

## UI

The Deployments page shows an **Auto deploy** panel when `[deploy] enabled = true`, with
per-target state and last successful commit. This is independent of `[[deployments]]`
git-push rows; both can coexist.

See also: [Migrating from auto-deploy.sh](migrating-to-deploy-runner.md),
[user-docs/deploy-targets.md](../user-docs/deploy-targets.md).