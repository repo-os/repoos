## TL;DR

`repoos upgrade` no longer deletes `~/.repoos` state on a legacy curl install. It now detects that layout, installs the new build under `~/.local/share/repoos`, removes only the six release payload names from the old root, rewrites the existing launcher to the new location, and leaves state and unknown files untouched. Ordinary standalone installs now carry unknown files into the replacement install instead of discarding them. One engineering round, one review pass (`good to go`), merged as `e1002d912599f03c56c06188ba8dc08bf7d389df`.

## Outcome

The bug was a whole-directory swap in `src/commands/upgrade.ts`: the install root was renamed aside and recursively deleted. That is only safe when the install root contains nothing but the install. Legacy curl installs unpacked the program straight into `~/.repoos`, which is also the machine-state directory (`servers/`, `services.json`, `local-check-slots/`, `agent-run-tmp/`), so the swap would have taken the state with it.

The shipped change separates the legacy case from a normal upgrade. On a legacy layout the release is staged beside the new default install path, the program is moved to `~/.local/share/repoos`, and only the six names that make up the release payload are removed from the old root. The launcher stays at the same `~/.local/bin/repoos` path, so running service units keep a stable entry point, but it now points at the new install. The existing server-version check still prints the restart instruction. State and anything else in `~/.repoos` stays where it was.

For an ordinary standalone root, non-payload entries are copied into the staged tree before the old root is displaced, so custom files beside the program survive. Download and extraction happen before the swap; a failed final rename restores the displaced root; an already-existing migration destination aborts before anything is touched. The payload list is exported from the upgrade module, and a new test parses `PAYLOAD_NAMES` out of `install.sh` and asserts the two lists agree. Tests build the legacy layout in temporary directories with no network access and never touch the real home directory. `user-docs/getting-started.md` now describes the migration.

Reviewer verdict on pass 1: **good to go**, no bugs found, change still relevant. The reviewer specifically confirmed the legacy-vs-`swapInstall` split, the `finally` cleanup, launcher regeneration, download-before-swap ordering, and that the diff adds no bare `node`/`npm`/`npx` spawns. The task closed out successfully (`release:success`).

## Process stats

- Engineering rounds: **1** (round 1, started 2026-11-28T05:37:11.384Z in the round record).
- Review rounds: **1**, pass 1 at 2026-11-28T05:37:48.213Z, verdict `good to go`.
- Wall clock, created to done: **1h 23m 16s** (2026-11-28T04:59:44Z → 2026-11-28T06:23:00Z).
- Close-out gate: **1334s** (reported complete at 06:22:44Z).
- Engineer: agent `engineer`, codex harness, model `gpt-6-luna`; session started 05:15:53.843Z, elapsed **1238s**, **3,988,270** tokens; cost not recorded.
- Reviewer: agent `reviewer`, cursor harness, model `composer-2.5`; started 05:37:14.420Z, elapsed **34s**; tokens and cost not recorded.
- Routing: `Model router (jev)`, model unknown, 0s elapsed; tokens and cost not recorded.
- Restarts or model swaps during the round: none recorded. `cli_override` and `model_override` were logged at 05:15:46Z, immediately before the task went `active` at 05:15:50Z.
- Total cost: not recorded. Total tokens are incomplete because only the engineer session reports a count.

## What went wrong

- **First check failed on formatting.** The engineer's first `repoos check` run failed at the formatter step even though the documentation build in that same invocation had succeeded. Running `bun run fmt` and re-running `REPOOS_CHECK_CHANGED=main repoos check` passed, including remote build, scoped tests, contrast audit and UI smoke. No code change was needed.
- **No crashes, stalls, failed handoffs or restarts.** Handoff was requested at 05:37:11Z, review returned `good to go` 37 seconds later, and the close-out gate completed without a retry.
- **Shots were skipped.** The handoff note says the docs site was skipped because no docs shot was declared. This was a documentation-only UI impact, and review did not treat it as a gap.
- **The close-out gate was slow but clean.** It took 1334s; there is no recorded failure or rerun.

The reviewer raised four edge cases rather than defects, and none was fixed on the branch: the legacy test exercises payload pruning and `install.sh` parity but not `cmdUpgrade` end to end; `isLegacyStateInstall` compares `installRoot()` with `join(home, ".repoos")` by string without `realpath`, so an unusual symlinked `HOME` could mis-detect; an interruption after the staged tree is renamed into place can leave duplicate program trees in `~/.repoos` until cleanup completes or the command is retried; and a pre-existing `~/.local/share/repoos` aborts the migration by design.

## Learnings

- **An install directory is not automatically disposable.** Install roots and state roots were historically allowed to overlap, and custom roots can hold user files. Upgrade code must prune an explicit payload list rather than delete the root. The directory contract already lives in `docs/install-layout.md`; that is the right place to keep the statement that `~/.repoos` is machine state only and that a reinstall replaces only tarball names.
- **Use `install.sh` as the reference implementation and test the relationship.** The installer already migrated legacy installs safely. Exporting `PAYLOAD_NAMES` and parsing the shell list in a test means a future release that adds a shipped top-level file cannot silently update one path and forget the other. Keep that parity test when touching install or release layout.
- **Carry unknown files through an ordinary swap.** Assuming the install owns every entry in its root is the same class of mistake as the legacy bug, just smaller. Copying non-payload entries forward and failing closed on an existing destination are cheap protections.
- **Test upgrade behavior with a temporary `HOME` and no network.** That constraint from the task notes produced tests that are safe to run anywhere and fast enough for the normal gate.
- **Docs can describe a policy before code enforces it.** `docs/install-layout.md` already said `~/.repoos` is state only, while `repoos upgrade` still swapped the root wholesale. When a doc states an invariant, grep for other code paths that implement the same operation (`install.sh`, `uninstall`, `upgrade`) and check them against it.

## Follow-ups

None filed — Linked tasks records none. The reviewer's edge cases (symlinked-`HOME` detection, interrupted migration leaving duplicate trees, no end-to-end `cmdUpgrade` test) were noted without a task; if they matter, they need filing separately.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
