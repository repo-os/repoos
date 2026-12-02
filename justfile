# This is a comment that acts as documentation when running `just --list`
default:
    @just --list

# stage and commit all current changes: `just commit "Describe the change"`
commit message:
    git add . && git commit -m {{quote(message)}}

# list tasks `repoos list`
list:
    repoos list

# plain git status
git-status:
    git status

# health check: is 7171 alive, is main dirty, are multiple servers conflicting
status:
    #!/usr/bin/env bash
    set -uo pipefail
    source scripts/just-ui.sh

    section "port 7171"
    pids=$(lsof -nP -iTCP:7171 -sTCP:LISTEN -t 2>/dev/null)
    if [ -z "$pids" ]; then
        warn "nothing listening on 7171"
    else
        count=$(echo "$pids" | wc -l | tr -d ' ')
        if [ "$count" -gt 1 ]; then
            fail "CONFLICT: $count processes listening on 7171"
        else
            ok "1 process listening"
        fi
        lsof -nP -iTCP:7171 -sTCP:LISTEN | tail -n +2 | awk '{printf "%s pid %s (%s) %s\n", $1, $2, $3, $9}' | indent_dim
    fi

    section "http"
    code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 http://127.0.0.1:7171/api/system/logs 2>/dev/null)
    if [ "$code" = "200" ]; then
        ok "alive: http://127.0.0.1:7171 responded 200"
    elif [ "$code" = "401" ]; then
        ok "alive: http://127.0.0.1:7171 responded 401 ${_d}(auth is on)${_r}"
    else
        fail "not responding (got: ${code:-none})"
    fi

    section "other repoos servers"
    procs=$(pgrep -fl "dist/cli/index.js serve" | sed -E 's#/Users/[^/]+/#~/#g')
    if [ -n "$procs" ]; then
        echo "$procs" | indent_dim
    else
        note "none found"
    fi

    section "git"
    branch=$(git branch --show-current)
    kv branch "$branch"
    if [ -n "$(git status --porcelain)" ]; then
        kv dirty "${_ylw}yes${_r}"
        git status --short | indent_dim
    else
        kv dirty "${_grn}no${_r}"
    fi

# Auth-less dev server for agents/browser tooling. Applies the [preview.*] overlay
# (auth off), binds 127.0.0.1 only, and runs as a preview child so it never reaps
# the real server. Run it from a task worktree or scratch checkout, NOT the
# checkout the real `repoos serve` is serving: two servers on one root would both
# spawn reviewers, and the second one's watchdog would think every active task is
# dead. See AGENTS.md "Auth-less dev server".

# auth-less UI server on a spare port (run from a worktree, not the served checkout): `just serve-noauth [port]`
serve-noauth port="7272":
    #!/usr/bin/env bash
    set -euo pipefail
    here="$(pwd -P)"
    for pid in $(pgrep -f "dist/cli/index.js serve" || true); do
        cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')
        if [ "$cwd" = "$here" ] && ! ps eww -p "$pid" 2>/dev/null | grep -q "REPOOS_PREVIEW_CHILD=1"; then
            echo "refusing: pid $pid is already serving this checkout ($here)." >&2
            echo "run this from a task worktree or a scratch worktree instead." >&2
            exit 1
        fi
    done
    bun run build
    echo "auth-less dev server: http://127.0.0.1:{{port}}"
    REPOOS_PREVIEW_CHILD=1 exec bun dist/cli/index.js serve --preview-overrides --port {{port}}

# ── runner setup ─────────────────────────────────────────────────────────

# set up bee (Arch) as a tailscale validation runner
[group('runner')]
setup-bee:
    just _setup-runner bee arch

# set up thinkpad (Arch) as a tailscale validation runner
[group('runner')]
setup-thinkpad:
    just _setup-runner thinkpad arch

# set up mini (macOS) as a tailscale validation runner
[group('runner')]
setup-mini:
    just _setup-runner mini macos

# internal: provision a remote tailscale host as a repoos-ci runner
# usage: just _setup-runner <host> <arch|macos>
[group('runner')]
[private]
_setup-runner host os:
    #!/usr/bin/env bash
    set -euo pipefail
    HOST="{{host}}"
    OS="{{os}}"

    # Under $HOME, not /tmp or /var/tmp: on Linux /tmp is commonly a RAM-backed
    # tmpfs with a per-user quota shared with the rest of that user's session
    # on the box, so this upload can hit "disk quota exceeded" for reasons
    # unrelated to this setup. On a macOS host running Docker Desktop, /tmp
    # and /var/tmp are BOTH excluded from its bind-mount file sharing by
    # default (verified live — only paths under $HOME are shared), so a build
    # context there would silently show up empty to `docker build`. $HOME
    # dodges both.
    echo "==> copying Dockerfile and validate.sh to $HOST"
    ssh "$HOST" 'mkdir -p ~/.repoos-build'
    scp scripts/remote-runner/Dockerfile.ci scripts/remote-runner/validate.sh "$HOST:~/.repoos-build/"

    if [ "$OS" = "arch" ]; then
        echo "==> installing Docker on $HOST (Arch)"
        ssh "$HOST" '
            if ! command -v docker >/dev/null 2>&1; then
                sudo pacman -Sy --noconfirm docker
                sudo systemctl enable --now docker
                sudo usermod -aG docker "$USER"
                echo "Docker installed — you may need to re-login for group membership to take effect"
            else
                echo "Docker already installed: $(docker --version)"
            fi
        '
    else
        echo "==> checking Docker on $HOST (macOS — must be installed via Docker Desktop)"
        ssh "$HOST" 'docker --version || { echo "ERROR: Docker not found. Install Docker Desktop from https://www.docker.com/products/docker-desktop/"; exit 1; }'
    fi

    echo "==> building repoos-ci image on $HOST"
    ssh "$HOST" "docker build -f ~/.repoos-build/Dockerfile.ci -t repoos-ci ~/.repoos-build"

    echo "==> installing validate.sh on $HOST"
    ssh -t "$HOST" "
        sudo mkdir -p /opt/repoos &&
        sudo install -m 755 ~/.repoos-build/validate.sh /opt/repoos/validate.sh &&
        rm -rf ~/.repoos-build &&
        echo done
    "

    echo "==> testing docker on $HOST"
    ssh "$HOST" "docker run --rm repoos-ci 'echo container ok'"
    echo "==> installing declared engineer CLIs (non-interactive)"
    repoos runners setup "$HOST" || true
    echo "==> $HOST is ready as a repoos-ci runner"

# set up mini (or a Linux host) as a NATIVE tailscale validation runner — no Docker,
# runs the configured project command directly on the host. Kept alongside the
# Docker path deliberately (#0521 review): both are real, maintained options,
# not one demoted to a manual/undocumented fallback. Set `runner = "native"`
# on this host's [[remoteValidation.tailscaleHosts]] row so RepoOS probes it
# correctly (see docs/remote-validation.md).
[group('runner')]
setup-mini-native:
    just _setup-runner-native mini

# Set up a Linux host for project-owned native validation commands.
[group('runner')]
setup-linux-native host:
    just _setup-runner-native {{host}}

# internal: provision a remote Linux or macOS host as a NATIVE (no-Docker) runner —
# usage: just _setup-runner-native <host>
[group('runner')]
[private]
_setup-runner-native host:
    #!/usr/bin/env bash
    set -euo pipefail
    HOST="{{host}}"

    echo "==> verifying git on $HOST"
    ssh "$HOST" "git --version"

    echo "==> installing native validate script on $HOST (user-level, no sudo)"
    ssh "$HOST" 'mkdir -p ~/.repoos-build'
    scp scripts/remote-runner/validate-macos.sh "$HOST:~/.repoos-build/"
    ssh "$HOST" 'mkdir -p ~/.local/bin && cp ~/.repoos-build/validate-macos.sh ~/.local/bin/repoos-validate && chmod 755 ~/.local/bin/repoos-validate && rm -rf ~/.repoos-build && echo done'

    echo "==> installing declared engineer CLIs (non-interactive)"
    repoos runners setup "$HOST" || true
    echo "==> $HOST is ready as a NATIVE repoos runner — remember to set"
    echo "    runner = \"native\" on its [[remoteValidation.tailscaleHosts]] row"

# Check health of all configured Docker-based validation runners.
# For each host: verify Docker + repoos-ci image, clean stale work dirs,
# run a quick smoke test of the --user setup introduced in the rm-fix.
# Pass --full to also run a real validation bundle against every runner.
[group('runner')]
check-runners *args:
    #!/usr/bin/env bash
    set -euo pipefail
    FULL=false
    for arg in {{args}}; do [ "$arg" = "--full" ] && FULL=true; done

    HOSTS=(nick@bee nick@thinkpad peckjachowski@mini)
    PASS=0; FAIL=0

    for HOST in "${HOSTS[@]}"; do
        echo ""
        echo "══ $HOST ══════════════════════════════"

        # 1. Docker running?
        if ! ssh "$HOST" 'docker info >/dev/null 2>&1'; then
            echo "  ✗ Docker not running"
            FAIL=$((FAIL+1)); continue
        fi
        echo "  ✔ Docker running"

        # 2. repoos-ci image present?
        if ! ssh "$HOST" 'docker image inspect repoos-ci >/dev/null 2>&1'; then
            echo "  ✗ repoos-ci image missing — run just setup-<host>"
            FAIL=$((FAIL+1)); continue
        fi
        IMG=$(ssh "$HOST" 'docker image inspect repoos-ci --format "{{{{.Id}}" | cut -c8-19')
        echo "  ✔ repoos-ci image $IMG"

        # 3. Validate.sh version (first line of the script for a quick sanity check)
        LOCAL_SUM=$(md5sum scripts/remote-runner/validate.sh 2>/dev/null | awk '{print $1}' || md5 -q scripts/remote-runner/validate.sh 2>/dev/null)
        REMOTE_SUM=$(ssh "$HOST" 'md5sum /opt/repoos/validate.sh 2>/dev/null | awk "{print \$1}" || md5 -q /opt/repoos/validate.sh 2>/dev/null')
        if [ "$LOCAL_SUM" = "$REMOTE_SUM" ]; then
            echo "  ✔ validate.sh up to date ($REMOTE_SUM)"
        else
            SHORTHOST=$(echo "$HOST" | cut -d@ -f2)
            echo "  ✗ validate.sh OUT OF DATE — run: just setup-$SHORTHOST"
            echo "    local:  $LOCAL_SUM"
            echo "    remote: $REMOTE_SUM"
            FAIL=$((FAIL+1)); continue
        fi

        # 4. Stale work dirs?
        STALE=$(ssh "$HOST" 'ls -d ~/.repoos-validate.* 2>/dev/null | wc -l | tr -d " "')
        if [ "$STALE" -gt 0 ]; then
            echo "  ⚠ $STALE stale validate dir(s) — cleaning..."
            ssh "$HOST" '
                for d in ~/.repoos-validate.*; do
                    [ -d "$d" ] || continue
                    docker run --rm -v "$d":/work -u 0 repoos-ci \
                        "chown -R $(id -u):$(id -g) /work" 2>/dev/null || true
                    rm -rf "$d" && echo "    cleaned $d"
                done
            '
        else
            echo "  ✔ no stale work dirs"
        fi

        # 5. Smoke test: run bun under --user to verify the permission fix
        echo "  → smoke test (bun --version as SSH user uid)..."
        if ssh "$HOST" 'docker run --rm \
            --user "$(id -u):$(id -g)" \
            -e BUN_TMPDIR=/tmp -e HOME=/tmp \
            repoos-ci "bun --version" >/dev/null 2>&1'; then
            BUN=$(ssh "$HOST" 'docker run --rm --user "$(id -u):$(id -g)" -e BUN_TMPDIR=/tmp -e HOME=/tmp repoos-ci "bun --version" 2>/dev/null')
            echo "  ✔ smoke test passed (bun $BUN as uid $(ssh "$HOST" id -u))"
        else
            echo "  ✗ smoke test failed — --user setup broken"
            FAIL=$((FAIL+1)); continue
        fi

        # 6. Disk space
        DISK=$(ssh "$HOST" 'df -h ~ 2>/dev/null | awk "NR==2{print \$4\" free of \"\$2}"')
        echo "  ✔ disk: $DISK"

        # 7. Optional full validation
        if [ "$FULL" = true ]; then
            echo "  → full validation (streaming output)..."
            SHA=$(git rev-parse HEAD)
            BUNDLE=$(mktemp /tmp/repoos-check-bundle.XXXXXX.bundle)
            git bundle create "$BUNDLE" HEAD >/dev/null
            scp -q "$BUNDLE" "$HOST:/tmp/repoos-check-bundle.bundle"
            rm -f "$BUNDLE"
            T0=$(date +%s)
            ssh "$HOST" "/opt/repoos/validate.sh /tmp/repoos-check-bundle.bundle $SHA 2>&1" \
                | while IFS= read -r line; do
                    ELAPSED=$(( $(date +%s) - T0 ))
                    printf "  [%3ds] %s\n" "$ELAPSED" "$line"
                done
            CODE=${PIPESTATUS[0]}
            ELAPSED=$(( $(date +%s) - T0 ))
            if [ "$CODE" -eq 0 ]; then
                echo "  ✔ full validation passed in ${ELAPSED}s"
            else
                echo "  ✗ full validation failed after ${ELAPSED}s (exit $CODE)"
                FAIL=$((FAIL+1)); continue
            fi
        fi

        PASS=$((PASS+1))
    done

    echo ""
    echo "══ results: $PASS passed, $FAIL failed ══════════"
    [ "$FAIL" -eq 0 ]

# ── dev ──────────────────────────────────────────────────────────────────

# dev HMR UI
[group('dev')]
dev:
    bunx vite --config src/ui-app/vite.config.ts

# serve on nohup `just serve` (port from repoos.toml `servePort`, else per-repo default; this repo pins 7171)
[group('dev')]
serve:
    nohup bun dist/cli/index.js serve --host 127.0.0.1 --quiet > .repoos/logs/server.out 2>&1 < /dev/null &

# stop THIS repo's background server (lock file first, then fall back to killing by port)
[group('dev')]
kill:
    #!/usr/bin/env bash
    set -uo pipefail
    source scripts/just-ui.sh
    bun dist/cli/index.js stop 2>&1 | indent_dim || true
    # Fallback: kill any stale process on the configured port that the lock missed
    port=$(bun -p "const fs=require('fs'); try { const t=fs.readFileSync('repoos.toml','utf8'); const m=t.match(/servePort\s*=\s*(\d+)/); m ? m[1] : '7171' } catch { '7171' }" 2>/dev/null || echo 7171)
    pids=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)
    if [ -n "$pids" ]; then
        warn "killing stale process(es) on port $port: $pids"
        echo "$pids" | xargs kill
    fi

    # A graceful RepoOS stop can take longer than half a second while it
    # flushes durable state. Do not start the replacement until the port is
    # actually free, or the new process will fail with a misleading
    # "port already in use" error and the readiness loop will wait needlessly.
    deadline=$((SECONDS + 15))
    escalated=0
    while lsof -nP -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1; do
        if (( SECONDS >= deadline )); then
            if (( escalated == 0 )); then
                # A frozen server (listening but not answering) never runs its
                # shutdown handler, so SIGTERM is ignored forever. Escalate to
                # SIGKILL, scoped to the pids still listening on THIS port.
                stuck=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)
                warn "port $port still in use after 15s; sending SIGKILL to: $stuck"
                echo "$stuck" | xargs kill -9 2>/dev/null || true
                escalated=1
                deadline=$((SECONDS + 5))
            else
                fail "port $port is still in use after SIGKILL (a process in an uninterruptible kernel wait cannot be killed until its call returns)"
                for p in $(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true); do
                    echo "pid $p state: $(ps -o stat= -p "$p" 2>/dev/null)" | indent_dim || true
                done
                lsof -nP -iTCP:"$port" -sTCP:LISTEN | indent_dim || true
                exit 1
            fi
        fi
        sleep 0.2
    done

# turn off git's file-watcher in every repo under ~/code (any depth up to 3) and stop its daemons `just clear`
[group('dev')]
clear:
    #!/usr/bin/env bash
    set -uo pipefail
    source scripts/just-ui.sh
    root="${REPOOS_CLEAR_ROOT:-$HOME/code}"
    before=$(pgrep -f 'fsmonitor--daemon' 2>/dev/null | wc -l | tr -d ' ')
    changed=0
    # real repos only (a `.git` directory); linked worktrees have a `.git` FILE and
    # are handled through their main repo's worktree list below
    while IFS= read -r gitdir; do
        [ -d "$gitdir" ] || continue
        repo=$(dirname "$gitdir")
        fsm=$(git -C "$repo" config --local --get core.fsmonitor 2>/dev/null || true)
        utc=$(git -C "$repo" config --local --get core.untrackedCache 2>/dev/null || true)
        if [ "$fsm" = "true" ] || [ "$utc" = "true" ]; then
            git -C "$repo" config --local core.fsmonitor false
            git -C "$repo" config --local core.untrackedCache false
            ok "$(basename "$repo"): fsmonitor + untrackedCache turned off"
            changed=$((changed + 1))
        fi
        # worktrees share the repo config, but each one may still run a daemon
        git -C "$repo" worktree list --porcelain 2>/dev/null | awk '/^worktree /{print $2}' | while read -r wt; do
            timeout 15 git -C "$wt" fsmonitor--daemon stop >/dev/null 2>&1 || true
        done
    done < <(find "$root" -maxdepth 3 -name .git -type d -not -path '*/node_modules/*' -not -path '*/.git/*' 2>/dev/null | sort)
    sleep 2
    after=$(pgrep -f 'fsmonitor--daemon' 2>/dev/null | wc -l | tr -d ' ')
    [ "$changed" -eq 0 ] && note "no repo under $root had the file-watcher enabled"
    ok "watcher daemons: $before -> $after"
    [ "$after" -gt 0 ] && note "remaining daemons belong to repos outside $root or are still shutting down"
    exit 0

# restart: stop, build, start, and wait for the HTTP health check
[group('dev')]
restart:
    #!/usr/bin/env bash
    set -euo pipefail

    source scripts/just-ui.sh
    started_at=$SECONDS
    port=$(bun -p "const fs=require('fs'); try { const t=fs.readFileSync('repoos.toml','utf8'); const m=t.match(/servePort\s*=\s*(\d+)/); m ? m[1] : '7171' } catch { '7171' }" 2>/dev/null || echo 7171)

    # Stop BEFORE building. The running server polls for a changed build and
    # auto-reloads (spawns a replacement and hands over); building first made it
    # start that handover just as `just kill` terminated it, so the two restarts
    # raced for the port and one lost with "bind failed".
    echo
    step 1 4 "Stopping the current server"
    just --quiet kill
    step 2 4 "Building RepoOS"
    bun run --silent build 2>&1 | indent_dim
    step 3 4 "Starting RepoOS on port $port"
    mkdir -p .repoos/logs
    nohup bun dist/cli/index.js serve --host 127.0.0.1 --quiet > .repoos/logs/server.out 2>&1 < /dev/null &
    server_pid=$!
    note "pid $server_pid"
    step 4 4 "Waiting for /api/health"
    deadline=$((SECONDS + 60))
    while (( SECONDS < deadline )); do
        if health=$(curl -fsS --max-time 2 "http://127.0.0.1:$port/api/health" 2>/dev/null); then
            echo "$health" | bun -e '
              const h = JSON.parse(await Bun.stdin.text());
              const rows = [
                ["project", h.projectName + " v" + h.version],
                ["root", h.root],
                ["tasks", h.taskCount],
                ["build", String(h.buildHash).slice(0, 12) + " @ " + h.buildAt],
                ["started", h.serverStartedAt],
              ];
              const tty = process.stdout.isTTY && !process.env.NO_COLOR;
              const d = (s) => (tty ? "\x1b[2m" + s + "\x1b[0m" : s);
              for (const [k, v] of rows) console.log("  " + d(String(k).padEnd(10)) + " " + v);
              if (h.buildAvailableHash) console.log("  " + d("note".padEnd(10)) + " newer build available (" + String(h.buildAvailableHash).slice(0, 12) + ")");
            ' 2>/dev/null || note "health: $health"
            printf '\n%s%s✔ RepoOS ready%s %sin %ss · http://127.0.0.1:%s%s\n' "$_b" "$_grn" "$_r" "$_d" "$((SECONDS - started_at))" "$port" "$_r"
            exit 0
        fi
        sleep 1
    done
    echo
    fail "RepoOS did not become ready within 60s"
    note "Last server log:"
    tail -40 .repoos/logs/server.out | indent_dim || true
    exit 1

# run the repoos.org landing page locally (standalone sibling project — own package.json) `just landing-dev`
# port 5176: repoos-ui-dev uses 5173, repoos-mobile-dev uses 5174, docs uses 5175
[group('dev')]
landing-dev:
    #!/usr/bin/env bash
    set -euo pipefail
    cd landing
    bun install
    bun run dev -- --port 5176

# run the docs.repoos.org user-docs site locally (standalone sibling project — own package.json) `just user-docs-dev`
# port 5175: repoos-ui-dev uses 5173, repoos-mobile-dev uses 5174 (see .claude/launch.json)
[group('dev')]
user-docs-dev:
    #!/usr/bin/env bash
    set -euo pipefail
    cd user-docs
    bun install
    bun run dev -- --port 5175

# ── build ────────────────────────────────────────────────────────────────

# full build `bun run build`
[group('build')]
build:
    bun run build

# build the landing page (output: landing/dist) `just landing-build`
[group('build')]
landing-build:
    #!/usr/bin/env bash
    set -euo pipefail
    cd landing
    bun install
    bun run build

# build the user-docs site (output: user-docs/.vitepress/dist) `just user-docs-build`
[group('build')]
user-docs-build:
    #!/usr/bin/env bash
    set -euo pipefail
    cd user-docs
    bun install
    bun run build

# build the native macOS Hub without opening Xcode `just macos-build`
[group('build')]
macos-build:
    #!/usr/bin/env bash
    set -euo pipefail
    # DerivedData lives outside the repo (#1096) — override with REPOOS_MACOS_DERIVED_DATA.
    derived="${REPOOS_MACOS_DERIVED_DATA:-$HOME/Library/Caches/RepoOS/macos-derived-data}"
    build_commit="$(git rev-parse --short HEAD)"
    build_commit_date="$(git show -s --format=%cI HEAD)"
    mkdir -p "$derived"
    xcodebuild -project macos/RepoOSHub.xcodeproj -scheme RepoOSHub -configuration Debug -sdk macosx -derivedDataPath "$derived" REPOOS_BUILD_COMMIT="$build_commit" REPOOS_BUILD_COMMIT_DATE="$build_commit_date" CODE_SIGNING_ALLOWED=NO build

# run the native macOS Hub from the command line `just macos-run`
[group('dev')]
macos-run: macos-build
    #!/usr/bin/env bash
    set -euo pipefail
    derived="${REPOOS_MACOS_DERIVED_DATA:-$HOME/Library/Caches/RepoOS/macos-derived-data}"
    open "$derived/Build/Products/Debug/RepoOS Hub.app"

# run native macOS Hub unit tests without opening Xcode `just macos-test`
[group('quality')]
macos-test:
    #!/usr/bin/env bash
    set -euo pipefail
    derived="${REPOOS_MACOS_DERIVED_DATA:-$HOME/Library/Caches/RepoOS/macos-derived-data}"
    result_root="${REPOOS_MACOS_XCRESULT_DIR:-$HOME/Library/Caches/RepoOS/xcresults}"
    build_commit="$(git rev-parse --short HEAD)"
    build_commit_date="$(git show -s --format=%cI HEAD)"
    mkdir -p "$derived" "$result_root"
    xcresult="$result_root/repoos-hub-$(date +%Y%m%d-%H%M%S).xcresult"
    xcodebuild -project macos/RepoOSHub.xcodeproj -scheme RepoOSHub -destination 'platform=macOS' -derivedDataPath "$derived" -resultBundlePath "$xcresult" REPOOS_BUILD_COMMIT="$build_commit" REPOOS_BUILD_COMMIT_DATE="$build_commit_date" CODE_SIGNING_ALLOWED=NO test

# ── quality ──────────────────────────────────────────────────────────────

# run repoos check
[group('quality')]
check:
    repoos check

# format code with oxfmt (TS/Vue/CSS; .oxfmtrc scopes it) `just fmt`
[group('quality')]
fmt:
    bun run fmt

# check formatting without writing `just fmt-check`
[group('quality')]
fmt-check:
    bun run fmt:check

# run the test suite under Bun (~5x faster) `just test` / `just test runtime`
[group('quality')]
test *args:
    bun run --bun test -- {{args}}

# run the test suite under Node (the fallback path) `just test-node`
# Calls node directly: bunfig.toml aliases `node` to Bun inside `bun run`, so
# `bun run test` can't reach Node at all. REPOOS_RUNTIME=node is still required
# so scripts/run-tests.mjs doesn't re-exec itself onto Bun.
[group('quality')]
test-node *args:
    REPOOS_RUNTIME=node node scripts/run-tests.mjs {{args}}

# ── db ───────────────────────────────────────────────────────────────────

# open the sqlite db, or run one query: `just db` / `just db "select * from sessions limit 5"`
[group('db')]
db *args:
    #!/usr/bin/env bash
    set -euo pipefail
    if ! command -v sqlite3 >/dev/null; then
        echo "error: sqlite3 CLI not found — brew install sqlite (the app itself uses bun:/node:sqlite, not this binary)" >&2
        exit 1
    fi
    if [ -z "{{args}}" ]; then
        exec sqlite3 -header -column .repoos/repoos.db
    else
        exec sqlite3 -header -column .repoos/repoos.db "{{args}}"
    fi

# per-model token/cache/cost rollup from the sessions table `just db-usage`
[group('db')]
db-usage:
    #!/usr/bin/env bash
    set -euo pipefail
    sqlite3 -header -column .repoos/repoos.db "
      SELECT codingAgent, model, COUNT(*) n,
             SUM(COALESCE(inputTokens,0))          AS input,
             SUM(COALESCE(cacheReadTokens,0))      AS cache_read,
             SUM(COALESCE(cacheCreationTokens,0))  AS cache_write,
             SUM(COALESCE(turns,0))                AS turns,
             ROUND(SUM(COALESCE(costUsd,0)),4)     AS cost_usd,
             ROUND(100.0*SUM(COALESCE(cacheReadTokens,0)) /
                   NULLIF(SUM(COALESCE(inputTokens,0))+SUM(COALESCE(cacheReadTokens,0)),0),1) AS cache_pct
      FROM sessions GROUP BY codingAgent, model ORDER BY n DESC;"

# raw per-event usage ground truth, most recent first `just db-usage-raw [sessionId]`
[group('db')]
db-usage-raw *sessionId:
    #!/usr/bin/env bash
    set -euo pipefail
    where=""
    [ -n "{{sessionId}}" ] && where="WHERE sessionId = '{{sessionId}}'"
    sqlite3 -header -column .repoos/repoos.db "
      SELECT substr(ts,1,19) ts, substr(sessionId,1,14) session, taskId, eventType,
             inputTokens input, cacheReadTokens cache_read, outputTokens output,
             turns, costUsd cost
      FROM session_usage_events $where ORDER BY id DESC LIMIT 40;"

# ── logs ─────────────────────────────────────────────────────────────────

# show the server-out log
[group('logs')]
wtf:
    tail .repoos/logs/server.out

# tail system logs
[group('logs')]
log:
    tail -f .repoos/logs/system.log

# tail a task's logs `just log-task 0187`
[group('logs')]
log-task id:
    tail -f .repoos/logs/tasks/{{id}}.log

# tail an agent's logs `just log-agent tech-debt`
[group('logs')]
log-agent id:
    tail -f .repoos/logs/agents/{{id}}.log

# curl the system logs API endpoint
[group('logs')]
api-log:
    curl -s http://127.0.0.1:7171/api/system/logs | jq '.logs[:20]'

# curl logs for a task `just api-log-task 0187`
[group('logs')]
api-log-task id:
    curl -s http://127.0.0.1:7171/api/tasks/{{id}}/logs | jq '.logs[:20]'

# show the live in-memory config of the running server (useful to verify a repoos.toml change was picked up)
[group('logs')]
server-config:
    #!/usr/bin/env bash
    set -euo pipefail
    COOKIE=$(mktemp)
    trap 'rm -f "$COOKIE"' EXIT
    CODE="${REPOOS_AUTH_DEV_BACKDOOR_CODE:-}"
    if [ -f .env ]; then source .env 2>/dev/null || true; CODE="${REPOOS_AUTH_DEV_BACKDOOR_CODE:-}"; fi
    curl -s -c "$COOKIE" -b "$COOKIE" -X POST http://127.0.0.1:7171/api/auth/verify-otp \
      -H "Content-Type: application/json" \
      -d "{\"email\":\"hello@repoos.org\",\"code\":\"$CODE\"}" > /dev/null
    curl -s -b "$COOKIE" http://127.0.0.1:7171/api/config | python3 -c "import sys,json; d=json.load(sys.stdin); print(json.dumps(d.get('config', d), indent=2))"

# ── mobile ───────────────────────────────────────────────────────────────

# build the mobile app's Android debug APK for rapid local testing `just build-android`
[group('mobile')]
build-android:
    #!/usr/bin/env bash
    set -euo pipefail
    if ! command -v brew >/dev/null || [ -z "$(brew --prefix openjdk@21 2>/dev/null)" ]; then
        echo "error: openjdk@21 not found — run: brew install openjdk@21" >&2
        exit 1
    fi
    sdk_root="$(brew --prefix)/share/android-commandlinetools"
    if [ ! -d "$sdk_root" ]; then
        echo "error: Android SDK not found at $sdk_root — run: brew install --cask android-commandlinetools" >&2
        exit 1
    fi
    if [ -f .repoos/dev-update-channel.env ]; then
        set -a
        source .repoos/dev-update-channel.env
        set +a
    fi
    export REPOOS_HUB_BUILD_COMMIT="${REPOOS_HUB_BUILD_COMMIT:-$(git rev-parse --short=12 HEAD)}"
    export REPOOS_APP_VERSION_CODE="${REPOOS_APP_VERSION_CODE:-$(git rev-list --count HEAD)}"
    cd mobile
    bun install
    bun run build
    bun run sync
    cd android
    export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
    export ANDROID_HOME="$sdk_root"
    export ANDROID_SDK_ROOT="$sdk_root"
    ./gradlew clean assembleDebug
    apk="app/build/outputs/apk/debug/app-debug.apk"
    cp -f "$apk" ../app-debug.apk
    echo "==> mobile/app-debug.apk ($(du -h ../app-debug.apk | cut -f1)) — copied from $apk"

# build the release-signed Android APK for a public download: `just build-android-release [tag]`
[group('mobile')]
build-android-release tag="":
    #!/usr/bin/env bash
    set -euo pipefail
    if ! command -v brew >/dev/null || [ -z "$(brew --prefix openjdk@21 2>/dev/null)" ]; then
        echo "error: openjdk@21 not found — run: brew install openjdk@21" >&2
        exit 1
    fi
    sdk_root="$(brew --prefix)/share/android-commandlinetools"
    if [ ! -d "$sdk_root" ]; then
        echo "error: Android SDK not found at $sdk_root — run: brew install --cask android-commandlinetools" >&2
        exit 1
    fi
    for var in REPOOS_ANDROID_KEYSTORE_PATH REPOOS_ANDROID_KEYSTORE_PASSWORD REPOOS_ANDROID_KEY_ALIAS REPOOS_ANDROID_KEY_PASSWORD; do
        if [ -z "${!var:-}" ]; then
            echo "error: $var is not set. A release APK must be signed with the release key, never the Android debug key." >&2
            echo "       See mobile/README.md → Release signing, and export all four variables." >&2
            exit 1
        fi
    done
    keystore="$REPOOS_ANDROID_KEYSTORE_PATH"
    case "$keystore" in
        /*) ;;
        *) keystore="$(pwd -P)/$keystore" ;;
    esac
    if [ ! -f "$keystore" ]; then
        echo "error: REPOOS_ANDROID_KEYSTORE_PATH does not exist: $keystore" >&2
        exit 1
    fi
    export REPOOS_ANDROID_KEYSTORE_PATH="$keystore"
    if [ -n "{{tag}}" ]; then
        export REPOOS_APP_VERSION="{{tag}}"
        export REPOOS_APP_VERSION="${REPOOS_APP_VERSION#v}"
    fi
    repo_root="$(pwd -P)"
    cd mobile
    bun install
    bun run build
    bun run sync
    cd android
    export JAVA_HOME="$(brew --prefix openjdk@21)/libexec/openjdk.jdk/Contents/Home"
    export ANDROID_HOME="$sdk_root"
    export ANDROID_SDK_ROOT="$sdk_root"
    # Clean so a version change from a previous local build always lands in
    # the APK (Gradle does not treat these env-derived values as task inputs).
    ./gradlew --no-configuration-cache clean assembleRelease
    apk="app/build/outputs/apk/release/app-release.apk"
    cp -f "$apk" ../app-release.apk
    fingerprint="$(bun "$repo_root/mobile/scripts/verify-release-apk.ts" ../app-release.apk)"
    echo "==> mobile/app-release.apk ($(du -h ../app-release.apk | cut -f1)) — release-signed, verified against $REPOOS_ANDROID_KEYSTORE_PATH"
    echo "==> release certificate SHA-256: $fingerprint"
    echo "    install with: adb install -r mobile/app-release.apk"

# build, verify, and publish the Android Hub APK to repoos.org; add --dry-run to build without upload
[group('mobile')]
publish-hub-apk *args:
    #!/usr/bin/env bash
    set -euo pipefail
    exec bun mobile/scripts/publish-hub-apk.ts {{args}}

# build the mobile app for the iOS Simulator (unsigned .app, no device/App Store signing) `just build-ios`
[group('mobile')]
build-ios:
    #!/usr/bin/env bash
    set -euo pipefail
    if ! xcodebuild -version >/dev/null 2>&1; then
        echo "error: full Xcode is required (Command Line Tools alone won't build) — install Xcode from the App Store, then: sudo xcode-select -s /Applications/Xcode.app" >&2
        exit 1
    fi
    cd mobile
    bun install
    bun run build
    bun run sync
    cd ios/App
    xcodebuild -project App.xcodeproj -scheme App -sdk iphonesimulator -configuration Debug -derivedDataPath ../build build
    app=$(find ../build/Build/Products -maxdepth 1 -iname "*.app" | head -1)
    echo "==> $app (iOS Simulator build — unsigned, not a device-installable .ipa)"

# build both mobile platforms `just build-mobile`
[group('mobile')]
build-mobile: build-android build-ios

# build, install and launch the Hub debug APK on Nick's phone (Tailscale adb) `just deploy-phone`
[group('mobile')]
deploy-phone *FLAGS:
    bun scripts/deploy-phone.ts {{FLAGS}}

# build and publish the private Android dev update channel
[group('mobile')]
publish-dev:
    bash scripts/publish-dev.sh

# ── release ──────────────────────────────────────────────────────────────

# show the released version (package.json) vs the latest git tag
[group('release')]
current-version:
    #!/usr/bin/env bash
    set -euo pipefail
    pkg=$(bun -p "require('./package.json').version")
    tag=$(git tag --sort=-v:refname | head -1)
    echo "package.json: $pkg"
    echo "latest tag:   ${tag:-none}"
    if [ -n "$tag" ] && [ "v$pkg" != "$tag" ]; then
        echo "note: package.json and latest tag disagree"
    fi

# cut a release: bump version, tag, and push `just release 0.5.31`
[group('release')]
release version:
    #!/usr/bin/env bash
    set -euo pipefail
    bump_started=0
    cleanup() {
        status=$?
        if [ "$status" -ne 0 ] && [ "$bump_started" -eq 1 ]; then
            git checkout HEAD -- package.json release-history.json CHANGELOG.md 2>/dev/null || true
        fi
        exit "$status"
    }
    trap cleanup EXIT

    if [ -n "$(git status --porcelain)" ]; then
        echo "error: working tree is dirty — commit or stash first" >&2
        exit 1
    fi

    branch=$(git branch --show-current)
    if [ "$branch" != "main" ]; then
        echo "error: releases are cut from main (currently on $branch)" >&2
        exit 1
    fi

    version="{{version}}"
    tag="v$version"

    if git rev-parse "$tag" >/dev/null 2>&1; then
        echo "error: tag $tag already exists" >&2
        exit 1
    fi

    echo "==> bumping package.json to $version"
    bump_started=1
    bun -e "const fs=require('fs'); const p=JSON.parse(fs.readFileSync('package.json')); p.version='$version'; fs.writeFileSync('package.json', JSON.stringify(p, null, 2) + '\n');"

    echo "==> writing committed release record"
    bun scripts/write-release-record.ts "$version"

    echo "==> running checks"
    bun run build
    repoos check

    echo "==> committing"
    git add package.json release-history.json CHANGELOG.md
    git commit -m "chore: release $tag"

    echo "==> tagging"
    git tag "$tag"

    echo "==> pushing main and tag"
    git push origin main
    git push origin "$tag"

    echo "==> done: $tag released"
    echo "    GitHub Actions will build dist and attach it to the GitHub Release: https://github.com/repo-os/repoos/actions/workflows/release.yml"

# Hard-restart the launchd-managed server and wait for it to answer (2026-10-26).
# `kill -9` alone can leave the launchd job "exited / not running" for minutes,
# so kickstart straight away. Needs the job label from `launchctl list | grep repoos.serve`.
revive label="com.repoos.serve.repoos-c4114ede":
    #!/usr/bin/env bash
    set -u
    pid=$(lsof -nP -tiTCP:7171 -sTCP:LISTEN || true)
    [ -n "$pid" ] && kill -9 $pid
    sleep 2
    launchctl kickstart "gui/$(id -u)/{{label}}" || true
    for i in $(seq 1 60); do
      code=$(curl -s -m 4 -o /dev/null -w '%{http_code}' http://127.0.0.1:7171/api/health || true)
      if [ "$code" = 200 ]; then echo "healthy after $((i*5))s"; exit 0; fi
      sleep 5
    done
    echo "server did not answer within 5 minutes"; exit 1
