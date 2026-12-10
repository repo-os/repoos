# Shared Android emulator accounting (#1324)

The host operator starts and stops the shared emulator with `~/bin/emu`; RepoOS
does not own its lifetime. Projects coordinate device use and the last user
stops it, as described in the [host guide](../user-docs/shared-android-host.md).

The host-wide local heavy-job pool discovers the reference wrapper by running
`~/bin/emu status`. An ADB emulator serial and state mean one occupied budget
unit, regardless of the number of projects. This direct observation avoids a
project-owned emulator lease that could outlive a crashed project. ADB status is
not boot readiness, can lag process startup or shutdown, and a missing, failing
or timed-out wrapper is treated as no observed emulator. Operators must avoid
starting it concurrently with unrelated work and check status. Other emulators
and wrappers outside this interface are not discovered.

Admission checks the observed unit and live process-owned slots under a separate
host-wide allocation lock. Check holders use the existing PID and stale
recovery, so a crashed project's check slots are always reclaimed. The deployed
`~/bin/emu` on bee does not write a starter PID file; emulator budget counts
while `emu status` reports the device and stops only after `emu stop`. An
emulator left running after a project crash is real host load and keeps counting
until an operator stops it. Automatic orphan reclaim is out of scope here and
needs wrapper changes (#1329).
Already running jobs are not stopped if the emulator starts or the limit drops;
new work waits until capacity is available. Processes using an older RepoOS do
not participate in the allocation lock or emulator accounting.

An emulator-backed check declares `sharedAndroidCheck = true` on its
`[[check.steps]]` row; `repoos check` sets `REPOOS_SHARED_ANDROID_CHECK=1`
before acquiring a heavy slot when that step is selected. At a limit of one it
may occupy one check slot alongside the emulator, avoiding deadlock;
other checks still wait. At larger limits the emulator occupies one unit and a
check occupies another. This exception admits extra load at limit one, so the
unchanged pressure guard still has the final say on starting the check. The
marker must only be used for work actually using the shared device. Nested heavy
commands inherit the existing held-slot marker and do not reacquire.

Host-level observation was chosen over per-project leases because a single
emulator can serve multiple projects and can survive any one project. This is
best-effort discovery, not a reservation around `emu start`; making startup
atomic with RepoOS admission would require changing the external host wrapper.
The pressure guard's verdict and thresholds are unchanged.
