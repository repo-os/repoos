# RepoOS Hub for Mac

This directory is the standalone native macOS RepoOS Hub. It is deliberately
independent from the root TypeScript package: the server and web application do
not import, build, or package anything from `macos/`, and the macOS target has
no third-party dependencies.

The scaffold ships a native sidebar workspace with a **local server registry**
(Application Support JSON). Adding or editing a server normalizes HTTPS origins
(or HTTP for a loopback development server such as `localhost:7171` — an example
port; use the address printed by `repoos serve`),
calls `GET /api/health` with a 10-second timeout, and only then persists the
entry. Adding takes only an address; the Hub derives the sidebar name from the
server's reported repository name (falling back to its address), and the
server's name, group, icon, color, and pin state remain editable from its
sidebar context menu. The window has no visible titlebar or toolbar row: the
native red/yellow/green window controls stay in their standard upper-left
position while the sidebar runs to the top edge and hosts the
back/forward/reload controls plus the sidebar toggle, with Settings in its
footer (#0855, #0857). A server row's context menu includes **Copy URL** (the
saved origin, scheme and port included, for local and remote servers) and its
left-edge color bar follows the repo color chosen in the embedded web UI. That
per-browser preference is shared through the first-party `repoos_repo_color`
cookie — no JavaScript bridge remains in the web view. A brand-new window opens
at 90% of the screen's visible frame rather than at its 880x520 minimum, so it
fills the screen like a browser; it stays resizable, and macOS frame restoration
takes over once the user has sized it (#0859). When the native sidebar is collapsed, a slim chevron
tab flush against the window's left edge brings it back. The main content area
loads the selected server's RepoOS web UI in an
isolated `WKWebView` (per-server data store, no native JavaScript bridge), with
native back/forward/reload and a **⌘K quick switcher** for servers, recents, and
pinned task contexts. Authorized servers can expose compact **attention summaries**
via `GET /api/hub/v1/summary` (Hub read capability in Keychain); the sidebar shows
fresh/stale/unavailable state, badges, native notifications, and an optional Dock
badge total. Cross-server task search in Cmd-K is opt-in per server via the Hub
task search API. See [`docs/native-hub-capabilities.md`](../docs/native-hub-capabilities.md)
and [`docs/native-hub-cross-server-search.md`](../docs/native-hub-cross-server-search.md).
and [`docs/native-hub-webkit.md`](../docs/native-hub-webkit.md)
for WebKit navigation, OAuth, and session behavior, and
[docs/macos-hub-navigation-retention.md](../docs/macos-hub-navigation-retention.md)
for recents and pinned-context retention rules.

## Requirements

- macOS 13 or later (the app declares a macOS 13 deployment target; per-server
  `WKWebsiteDataStore` identifiers, which persist sessions across relaunches,
  are macOS 14+, so on 13 the Hub falls back to in-memory per-server stores)
- Xcode 15 or later, with the macOS platform installed
- An Apple ID configured in Xcode for development signing (only needed to run
  a signed build from Xcode; command-line verification uses ad-hoc/no signing)

## Build and test from a checkout

From the repository root:

```sh
REPOOS_BUILD_COMMIT="$(git rev-parse --short HEAD)"
REPOOS_BUILD_COMMIT_DATE="$(git show -s --format=%cI HEAD)"
xcodebuild -project macos/RepoOSHub.xcodeproj \
  -scheme RepoOSHub \
  -configuration Debug \
  -sdk macosx \
  -derivedDataPath "${REPOOS_MACOS_DERIVED_DATA:-$HOME/Library/Caches/RepoOS/macos-derived-data}" \
  REPOOS_BUILD_COMMIT="$REPOOS_BUILD_COMMIT" \
  REPOOS_BUILD_COMMIT_DATE="$REPOOS_BUILD_COMMIT_DATE" \
  CODE_SIGNING_ALLOWED=NO build

xcodebuild -project macos/RepoOSHub.xcodeproj \
  -scheme RepoOSHub \
  -destination 'platform=macOS' \
  -derivedDataPath "${REPOOS_MACOS_DERIVED_DATA:-$HOME/Library/Caches/RepoOS/macos-derived-data}" \
  -resultBundlePath "${REPOOS_MACOS_XCRESULT_DIR:-$HOME/Library/Caches/RepoOS/xcresults}/local.xcresult" \
  REPOOS_BUILD_COMMIT="$REPOOS_BUILD_COMMIT" \
  REPOOS_BUILD_COMMIT_DATE="$REPOOS_BUILD_COMMIT_DATE" \
  CODE_SIGNING_ALLOWED=NO test
```

The same project can be opened in Xcode with:

```sh
open macos/RepoOSHub.xcodeproj
```

Select the `RepoOSHub` scheme and press Run. For local development signing,
choose a Team under the target's **Signing & Capabilities** tab. Distribution
signing, hardened runtime, notarization, and secrets belong in a future
release workflow; no signing identity or credential is committed here.

Xcode build output and `.xcresult` bundles must live **outside** the repository
(default: `~/Library/Caches/RepoOS/macos-derived-data` and
`~/Library/Caches/RepoOS/xcresults`, overridable with `REPOOS_MACOS_DERIVED_DATA`
and `REPOOS_MACOS_XCRESULT_DIR`). RepoOS's branch guard refuses to commit them.
`.xcresult` archives can embed compressed machine-wide diagnostics that GitHub
secret scanning does not decode — never copy DerivedData or result bundles into
the tree for verification. `just macos-build`, `just macos-test`, and
`macos/scripts/hub-snapshots.sh` already point outside the repo.

### Isolated QA registry

The Hub normally stores saved servers in
`~/Library/Application Support/RepoOS Hub/servers.json`. Before launching a QA
build, set `REPOOS_HUB_SUPPORT_DIRECTORY` on the Hub process to a disposable
directory. For example, in Xcode add this under **Run → Arguments → Environment
Variables** before pressing Run:

```text
REPOOS_HUB_SUPPORT_DIRECTORY=$HOME/Library/Caches/RepoOS/hub-qa-support
```

For a command-line launch, pass it directly to the app executable:

```sh
derived_data="$HOME/Library/Caches/RepoOS/macos-derived-data"
env REPOOS_HUB_SUPPORT_DIRECTORY="$HOME/Library/Caches/RepoOS/hub-qa-support" \
  "$derived_data/Build/Products/Debug/RepoOS Hub.app/Contents/MacOS/RepoOS Hub"
```

Setting `HOME` alone does not redirect the macOS Application Support directory.
Use an isolated registry before the first launch; do not use your regular Hub
registry for QA.

### Layout snapshots

The Hub has no browser preview. `macos/scripts/hub-snapshots.sh` renders the
sidebar, the server summary popover, and the Tabs-mode top bar offscreen to PNGs
for review:

```sh
macos/scripts/hub-snapshots.sh
```

They land in `macos/.build/snapshots/` by default; `HUB_SNAPSHOT_DIR` overrides
the directory and `HUB_SNAPSHOT_SET=shots` writes the light-appearance handoff
set. The snapshot tests skip unless `HUB_SNAPSHOT_DIR` is set, so the normal
`xcodebuild test` run is unchanged. The repo's `[[shot.targets]]` row (declared
in human-owned `repoos.toml`) runs the same script at handoff and attaches the
PNGs to a task that touches Hub sources.

An offscreen snapshot shows the view's content, not how a real window sizes or
ornaments it. Use an XCUITest with `XCTAttachment` when the window frame,
traffic lights, or titlebar/tab-strip geometry is the question. See
[`docs/macos-hub-snapshots.md`](../docs/macos-hub-snapshots.md).

## Local server discovery (Add server)

The **Add server** sheet calls `LocalServerDiscovery` to populate **Running locally**.

**Primary source:** `~/.repoos/servers/<port>.json` files written by `repoos serve` (#0845).
Hub reads every `*.json` in that directory, skips malformed or unknown-schema files, and
validates each entry before showing it: the recorded PID must still be alive, and
`GET /api/health` must return `ok: true` with a `root` that matches the registry entry
(parallel probes, ~1.25 s timeout, one retry on timeout). Stale files are left on disk;
Hub does not delete them.

When the registry directory is **missing or empty**, Hub falls back to the bounded port
scan from #0844: it prefers **`/usr/sbin/lsof`** (`-iTCP:7000-7999 -sTCP:LISTEN`) to learn
which ports have listeners, then health-checks only those ports. If `lsof` is missing,
errors, or is blocked, Hub scans the full 7000–7999 range with bounded concurrency. An
empty `lsof` result means “no listeners” and does not trigger a full-range scan.

**Scan again** in the sheet re-runs the port scan and appends any new hits after the
registry-validated rows (same port is not duplicated).

If the Hub app is sandboxed, reading `~/.repoos/servers` may fail; discovery degrades to
the scan fallback without crashing. Distribution signing should grant read access to that
path (see signing tasks #0577–#0580).

`LocalServerDiscoveryTests` and `RunningServerRegistryDiscoveryTests` cover registry and
scan behaviour with fakes. An optional live test (`testLiveDiscoveryFindsLocalRepoOSWhenServingOn7559`)
skips unless `GET http://localhost:7559/api/health` reports `ok: true`.

## Starting a local server (`repoos service`)

`LocalRepoOSServiceController` runs `repoos service start|stop|restart`. A Finder or
Dock launch inherits only `/usr/bin:/bin:/usr/sbin:/sbin`, so the CLI's
`#!/usr/bin/env node` shebang could not find Node (`env: node: No such file or
directory`). `LocalRepoOSLaunchPlanner` (task #1284) therefore never executes a
JavaScript entry through its shebang:

- It finds `repoos` in `/opt/homebrew/bin`, `~/.bun/bin`, `/usr/local/bin`,
  `~/.local/bin`, then the Node and Bun bin directories of version managers (nvm under
  `$NVM_DIR` or `~/.nvm`, mise, and asdf; newest version first), then the inherited PATH.
  Symlinks are resolved to the real entry.
- A shell launcher (the curl-installed `~/.local/bin/repoos`) runs directly; it probes
  its own runtimes.
- Otherwise it runs `<runtime> <entry>` with an explicit runtime. A `REPOOS_BUN_PATH`
  that is set is authoritative: if it is not executable, the planner does not search for
  Bun elsewhere and falls back to Node. Without it, Bun (the default) is searched, then
  Node. A runtime in the same directory as the chosen `repoos` comes first, so an
  npm-installed `repoos` runs under its own Node.
- Node must be **20.6 or newer**, the minimum the install hints document. An older Node
  is rejected with a message that says Bun or Node.js 20.6+ is needed; the search goes on
  to a newer Node further down the list. A Node whose version cannot be read is skipped. `REPOOS_RUNTIME=node`
  pins Node.
- The child's PATH gets the runtime's directory and the standard bin directories, so
  the CLI's own subprocesses resolve `node` and `bun`.
- A missing `repoos` or runtime throws `LocalRepoOSLaunchError`, whose text is plain
  English and says how to install the missing piece.

`LocalRepoOSLaunchPlannerTests` drive the planner with a fake file system and a stripped
PATH. Nothing in the test runs `repoos`.

### Registry and removal hardening (#1284)

- `servers.json` that cannot be read is moved aside as `servers.unreadable-<time>.json`
  before the Hub starts with an empty list. If that move fails, the store blocks all
  saves for the session, so the unreadable file is never replaced.
- Removing a server saves the registry first and only then drops its in-memory web data
  store, so a failed save keeps the server's sign-in. A failed save also restores the
  in-memory registry, so a later unrelated save cannot persist the change the user was
  told failed. Adding or editing a server rolls back the same way, including the
  retained-workspace and residency-order state that the save path touches. Deleting also resyncs
  the attention and cross-server search state, which previously kept the removed entry.
- Removal does **not** call `WKWebsiteDataStore.remove(forIdentifier:)`. In an isolated
  XCTest host that call crashed WebKit's `WebsiteDataStoreIO` thread (EXC_BAD_ACCESS) even
  for a store that was never created, and remove-then-re-add is the reported crash.
  Removed servers' website data stays on disk until a verified cleanup exists.
- Entry lookups use `indexedByID()` instead of `Dictionary(uniqueKeysWithValues:)`, which
  aborts on a duplicate id.

### Verification status

Covered by unit tests: the planner's runtime and PATH resolution, the set-aside of an
unreadable registry, duplicate-id indexing, and remove-then-re-add through `HubAppState`.
Not verified here: a signed build, a real Finder launch, and a crash log from a machine
that reproduced the crash. Those are a separate human-verify task.

## Project boundary

`macos/RepoOSHub.xcodeproj` is the native build entry point. Root commands such
as `bun run build`, `bun run test`, and the RepoOS web UI smoke test remain
unchanged and do not build this target. The macOS CI workflow runs the two
`xcodebuild` commands above on a macOS runner so Swift compile and unit-test
regressions are caught separately.
