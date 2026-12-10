# Shared Android host

When several RepoOS projects run native Android checks on one host, share at most
one headless emulator, with 2 GB RAM. Check `emu status` first; never start a
separate emulator when the shared one exists. Coordinate users of the device:
reuse it across tasks and stop it after the last check finishes. A shared device
is mutable, so coordinate tests that change its state as well. This guidance can
also be adopted by the future native RepoOS Hub mobile testing work (#0300).

## Reference wrapper

The following Linux/Bash setup is a **proposed** wrapper shape, not a verbatim
copy of what is deployed on bee today (`~/bin/emu` on bee matches the commands
below but does not write `/tmp/emu.starter.json`). It needs `flock`, `python3`
(for JSON quoting in the starter file), an Android SDK and an existing AVD.
Save it as `~/bin/emu`, make it executable, and adjust
`AVD`, `ADB` and `EMU` for your host. Port 5590 must be available. A concurrent
start can return “another start is in progress”; wait for the first start to
finish before using the device. `status` reports ADB registration, not boot
completion. Coordinate stop with other users; this wrapper does not track them.

Before `emu start`, export who is starting the device so RepoOS can tell an
orphan from a live project. `EMU_STARTER_PID` and `EMU_STARTER_START_TOKEN`
must name a live process (RepoOS check slots record the same token pair on the
holder PID). `EMU_STARTER_PROJECT` is optional context for operators.

```bash
#!/usr/bin/env bash
# Shared Android emulator for every project on this host. One at a time, 2 GB, headless.
# emu start [avd]  - start (or reuse) the shared emulator and wait for boot
# emu stop         - kill it (always do this when finished)
# emu status
AVD=${2:-tiao-api36}; PORT=5590; SER=emulator-$PORT
ADB=$HOME/Android/Sdk/platform-tools/adb; EMU=$HOME/Android/Sdk/emulator/emulator
STARTER_JSON=/tmp/emu.starter.json
write_starter() {
  [ -n "$EMU_STARTER_PID" ] && [ -n "$EMU_STARTER_START_TOKEN" ] || return 0
  proj=${EMU_STARTER_PROJECT:-}
  printf '{"pid":%s,"startToken":%s,"project":%s}\n' \
    "$EMU_STARTER_PID" \
    "$(printf '%s' "$EMU_STARTER_START_TOKEN" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')" \
    "$(printf '%s' "$proj" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')" \
    >"$STARTER_JSON"
}
case "$1" in
 start)
  if $ADB devices | grep -q "^$SER"; then write_starter; echo "reusing $SER"; exit 0; fi
  exec 9>/tmp/emu.lock; flock -n 9 || { echo "another start is in progress"; exit 1; }
  nohup $EMU -avd $AVD -port $PORT -memory 2048 -read-only -no-snapshot -no-window -no-audio -gpu swiftshader_indirect >/tmp/emu.log 2>&1 &
  $ADB -s $SER wait-for-device; until [ "$($ADB -s $SER shell getprop sys.boot_completed 2>/dev/null | tr -d "\r")" = 1 ]; do sleep 3; done
  write_starter; echo "$SER ready";;
 stop) rm -f "$STARTER_JSON"; $ADB -s $SER emu kill 2>&1 | tail -1;;
 status) $ADB devices | grep "^$SER" || echo "not running";;
 *) echo "usage: emu start [avd] | stop | status";;
esac
```

A reuse response can occur while another start is still booting, so wait for
`sys.boot_completed` to be `1` before testing. Stop is asynchronous; wait for
`emu status` to say `not running` before another start. The wrapper only checks
its configured port, so inspect `adb devices` for other emulators first. If a
startup hangs, inspect `/tmp/emu.log` and resolve the host issue before retrying.

## RepoOS heavy-job accounting

RepoOS checks `~/bin/emu status` when admitting a local heavy job and counts the
reported shared emulator once for the host, across projects. The wrapper must be
executable and return a line beginning with `emulator-<port>` followed by its
ADB state. ADB registration can lag startup and shutdown; failed or timed-out
status probes cannot establish that the emulator is running. Do not start the
emulator concurrently with unrelated heavy work, and verify status before
relying on the budget. RepoOS does not start the device. When the wrapper writes
`/tmp/emu.starter.json` and that starter process has exited while no
`sharedAndroidCheck` job holds a slot, RepoOS best-effort runs `emu stop` so the
host is not blocked until an operator intervenes. Wrappers without a starter file
behave as before: a left-over emulator is real load and keeps counting until
`emu stop`. Stats probes never call `emu stop`; admission does the reclaim.

Declare emulator-backed check steps with `sharedAndroidCheck = true` on the
`[[check.steps]]` row (see [checks](check.md)); `repoos check`, handoff, and
close-out set `REPOOS_SHARED_ANDROID_CHECK=1` automatically when such a step is
in the selected plan. At a heavy-slot limit of one, this allows one such check
to run with the emulator; other heavy jobs wait. You can still set
`REPOOS_SHARED_ANDROID_CHECK=1` manually for ad-hoc commands. The marker does not
coordinate mutable device state outside the RepoOS pool.
All projects must use a RepoOS version with this accounting for the host-wide
limit to apply consistently.

## Host-wide Gradle limits

Put these in the user's `~/.gradle/gradle.properties`, not separately in each
project. Project settings can override them; check for overrides when diagnosing
resource use. Projects may still set their own Gradle heap size.

```properties
org.gradle.daemon.idletimeout=600000
org.gradle.workers.max=4
kotlin.daemon.jvmargs=-Xmx1g
```

These retire idle Gradle daemons after ten minutes, limit Gradle workers to four,
and set the Kotlin daemon heap to 1 GB. They do not cap the number of daemons
across projects or the total host memory.

## Verification on bee

On 2026-12-09, `emu status` initially reported `not running` and `adb devices -l`
listed no devices. Two simultaneous `emu start` commands returned exit codes 1
and 0: one reported `another start is in progress`, the other
`emulator-5590 ready`. `emu status` showed `emulator-5590 device`; `emu stop`
returned `OK`. Status still showed the device immediately after stop, but after
five seconds reported `not running`. A subsequent `emu start`, `emu start`,
`emu status`, `emu stop`, and status after ten seconds returned respectively
`emulator-5590 ready`, `reusing emulator-5590`, `emulator-5590 device`, `OK`,
and `not running`. The emulator warned that its ADB port 5591 is outside the
recommended range; ADB worked in this run.
