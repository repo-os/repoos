# Shared iOS host

On a shared Mac, reuse one persistent simulator per project or, when projects
agree to share it, one per host. Never create and delete a simulator for each
run: first boot is expensive. Record the agreed device's UDID and ownership;
never boot, erase, shut down, or delete another project's simulators. Check
`xcrun simctl list devices` when choosing an existing device, and create an
owned device once if needed. Point every participating project at the same UDID
and lock file. Only one user may use that device at a time, including while
resetting it or stopping it.

Reset the app's own data between runs using the project's test setup (for
example, uninstall and reinstall its app), rather than recreating the device.
If a full UI test needs a clean simulator, coordinate with all users, hold the
same lock, shut down and `simctl erase` **only the agreed UDID**, then boot it
again. Erase removes all apps and data on that device; use it only when its
owners agree. Never use `all` or `booted` as a target on a shared host.

## Reference wrapper

This macOS/Python 3 example uses an existing simulator and an advisory kernel
lock. Save it as `~/bin/ios-sim`, make it executable, and replace the UDID with
the agreed owned device. All users must use the same account, wrapper and lock
path; other tools do not honor the lock automatically. `run` holds the lock
for the entire command, including setup and cleanup. The lock is released when
its holder and any children inheriting it exit, including after a crash. Do not
unlink the lock file: doing so can create two independent locks. A persistent
simulator remains booted after `run`; coordinate before stopping it.

```python
#!/usr/bin/env python3
import fcntl
import os
import subprocess
import sys

UDID = "REPLACE-WITH-OWNED-SIMULATOR-UDID"
LOCK = os.path.expanduser("~/ios-sim.lock")

def simctl(*args):
    return subprocess.run(["xcrun", "simctl", *args], check=True)

def start():
    # bootstatus waits for both an already booted device and a new boot.
    devices = subprocess.check_output(
        ["xcrun", "simctl", "list", "devices", "booted", "-j"], text=True
    )
    import json
    booted = any(d["udid"] == UDID for group in json.loads(devices)["devices"].values() for d in group)
    if not booted:
        simctl("boot", UDID)
    simctl("bootstatus", UDID, "-b")

args = sys.argv[1:]
if not args or args[0] not in ("start", "stop", "status", "run"):
    sys.exit("usage: ios-sim start | stop | status | run command [args...]")
if args[0] == "status":
    simctl("list", "devices")  # Find the configured UDID and its state.
    sys.exit(0)
if args[0] == "run" and len(args) < 2:
    sys.exit("run requires a command")
with open(LOCK, "a") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    if args[0] == "stop":
        simctl("shutdown", UDID)
    else:
        start()
        if args[0] == "run":
            # Preserve the lock across exec and until inheriting children exit.
            os.set_inheritable(lock.fileno(), True)
            os.environ["IOS_SIMULATOR_UDID"] = UDID
            os.execvp(args[1], args[1:])
```

Use `ios-sim run <test command>` for the whole device session; configure the
command to use `IOS_SIMULATOR_UDID` explicitly. `start` and `stop` serialize
with sessions but do not reserve the device after they return. `status` is a
read-only snapshot and does not reserve it. To erase, run an agreed reset script
under `ios-sim run` that shuts down, erases and boots **that UDID**, and waits
for boot before testing; do not invoke `ios-sim` recursively from that script,
as it already holds the lock. The wrapper is a reference, not a claim of live
host verification.

## RepoOS heavy-job accounting

RepoOS currently probes the shared Android wrapper, but does **not** count a
booted iOS simulator as a separate heavy-job unit. Counting it safely also needs
an iOS check marker and host-wide admission semantics: a probe alone would
block the very check using the simulator when the heavy-job limit is one.
Until those exist, coordinate simulator boots and other heavy jobs on the host;
the lock above serializes simulator users but does not reserve RepoOS heavy-job
capacity. The normal pressure guard still applies. Do not assume an idle booted
simulator is included in the heavy-job count.
