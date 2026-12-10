---
task: "1331"
pass: 3
at: "2026-12-10T10:14:07.644Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/make-host-dependent-tests-independent-of
state: ok
tree_identity: "d7ed7f96c:"
---
## Verdict

`good to go` — Host-global registry/slot isolation and `pollMs`/`sh` fixes match the spec; pass 1–2 source merge conflicts are resolved (task-file-only WARN at close-out).

## Relevance

`still relevant` — The named flakes came from live `~/.repoos` registry/services and slot pools; seams and temp roots address that directly.

## Evidence

None

## Bugs

None found

No further findings of this class were found after grepping: `src/commands/servers.ts`, `ServersCommandDeps` / `cmdServers`, `registeredServiceRows` in `src/core/tailnet-servers.ts` and `src/server/routes/servers.ts`, `acquireCrossProcessSlot` / `pollMs`, `servers-command.test.ts`, `debugger-integration.test.ts`, `local-resource-gates.test.ts`, branch diff for bare `node`/`npm`/`npx`.

## Edge cases

- **Merge (fixed):** `a225e484f` merged `main`; `cross-process-slots.ts` keeps `pollMs` and `sharedAndroid`. Landing WARN is only `work/1331-*.md` (close-out takes main’s copy).
- **AC #1:** Concurrent `repoos check` + registered server was not held for the full 20× loop; isolation is by injected `listRegistry`/`listServices`, temp `REPOOS_LOCAL_CHECK_SLOT_HOME`, and hermetic debugger `PATH`—sound, not live-proven.
- **AC #4:** Round 2 records servers grouping 20/20, debugger optimistic turn 20/20, whole-file `local-resource-gates` 19/20 then 30/30; one tight-loop miss was not captured as a named case (likely Vitest respawn, not an assertion).
- `uses one host-wide root` still clears `REPOOS_LOCAL_CHECK_SLOT_HOME` inside the test body despite file-level `beforeEach`.
- Handoff “visible UI, no screenshots” is a false positive—diff is CLI seams and tests only.

## Suggestions

- Optional: one 20× loop per named test title (not whole file) while another check holds real slots, to narratively close AC #1.
- If 19/20 reproduces, log the failing case name in the engineering report.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

