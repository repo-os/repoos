## TL;DR

Doctor now warns when more than one distinct Codex installation is on PATH, and the Codex compatibility probe requires a successful shell-command event, not just a model answer. The live 0.175 incident itself was root-caused to a stale 0.167 code-mode host selected from the server's PATH and has been left to the already-filed human verification task #1343. The change merged as `5f9666789f6540b6e82436a7ea56c8302fdb6dff`; review verdict was **good to go**.

## Outcome

The shipped change closes the detection gap that let the mini failure go unnoticed. `repoos doctor` now identifies distinct Codex executables on PATH and explains how stale `codex-code-mode-host` links can make a newer Codex binary talk to an older host; repeated paths and symlinks resolving to the same executable do not trigger the warning. The Codex one-shot compatibility probe now asks for a harmless shell command and requires a completed command-execution event with a zero exit code and the expected output, so a text-only model response can no longer pass the seam after a failed tool call. The probe uses the same unattended permission flag as engineering turns.

The original reproduction was not a RepoOS spawn defect. The mini had two installs: Homebrew Codex 0.175 in `/opt/homebrew/bin`, and an older standalone 0.167 whose `codex` and `codex-code-mode-host` symlinks lived in `~/.local/bin`. Homebrew does not link `codex-code-mode-host` into `/opt/homebrew/bin`, so 0.175 resolved the host by PATH. The RepoOS server's PATH includes `~/.local/bin` while an interactive SSH shell did not, so under RepoOS the new binary spoke to the old host and the transport broke. Moving the stale links aside fixed the host. This branch addresses the remaining RepoOS-side work: warn on duplicate installs and make the probe exercise real tool execution.

Two acceptance criteria remain outside this branch by design: live reproduction and certification of Codex 0.175+ on the mini, and adding a 0.175 row to `src/core/agent-compatibility.json` only after that live verification. Both were split to #1343. The review pass recorded no code defects and judged the branch still relevant to the recorded root cause.

## Process stats

- Dev rounds: 1 engineering round (codex / `gpt-6.1-terra`).
- Review rounds: 1 pass, verdict `good to go` (state `ok`).
- Wall clock, created to done: 5h 35m 40s (2026-12-10T15:35:15Z → 2026-12-10T21:10:55Z).
- Close-out gate: 871s.
- Priority/type: p2 bug in area `core`.

| Role | Agent | Model | Started | Elapsed | Tokens | Cost | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| engineer | codex | gpt-6.1-terra | 2026-12-10T19:54:37.456Z | 1296s | 28,277,559 | not recorded | finished |
| reviewer | reviewer | composer-2.5 | 2026-12-10T20:41:54.242Z | 45s | not recorded | not recorded | finished |
| routing | Model router (jev) | unknown | 2026-12-10T20:41:50.150Z | 0s | not recorded | not recorded | finished |

No model swaps or agent restarts were recorded. The engineer was resumed once (`↻ resuming engineer to read queued message` at 2026-12-10T20:24:25Z) because a queued message had to be read before review. Three engineer turns ended without a handoff, each exiting with code 0; tokens and cost for the reviewer and router were not recorded.

## What went wrong

- **Initial diagnosis was wrong.** The first theory was a RepoOS spawn bug (env, stdin handling, process group) breaking the `code_mode_host` feature. The recorded root cause instead was the stale 0.167 host binary selected via the server's PATH. The workaround on mini, `[features] code_mode_host = false`, masked the real conflict. Resolution: fix the host's PATH/symlinks and implement duplicate-install detection plus a real tool-call probe.
- **Doctor's probe gave false confidence.** `repoos doctor --probe codex --yes` passed 8/8 seams on the same binary even though every engineer tool call failed. The probe did not exercise tool execution. Resolution: the probe now demands a completed shell-command event with zero exit status and expected output.
- **Three turns ended without requesting review.** At 2026-12-10T20:15:58Z, 20:21:32Z and 20:24:25Z the engineer exited cleanly without a handoff, each time noting that live 0.175 verification was still missing. A queued message deferred the handoff (`handoff_deferred: 1 queued message(s) must be read before review`). Resolution: the acceptance criteria were rescoped at 2026-12-10T20:24:15Z (2 added, 3 removed), the human-only verification was split to #1343, and the engineer was resumed to read queued messages. The task then moved to review at 2026-12-10T20:41:48Z.
- **Live certification was impossible in-session.** The engineer environment had Codex 0.160, so neither a live 0.175 engineer turn nor a live compatibility probe could be observed. Resolution: no 0.175 row was added to `agent-compatibility.json`, and verification was filed as human task #1343 rather than claimed.
- **Close-out was slow.** The close-out gate took 871s before release succeeded at 2026-12-10T21:10:55Z. No flaky check or gate failure was recorded; the wait is noted, not explained, in the available facts.

## Learnings

- A successful text-only model response does not prove the command-execution transport works. Compatibility probes must exercise a real tool call. This belongs in `docs/agent-compatibility.md` and `user-docs/coding-harness-compatibility.md`, both of which were updated here.
- PATH differences between an interactive shell and the RepoOS server can select different companion binaries even when the same top-level Codex executable is used. When diagnosing "works outside RepoOS, fails under it", compare the full resolved PATH and every companion binary, not just the main executable.
- Version probes should check the whole binary family (`codex` plus `codex-code-mode-host`), not only the entry point. A stale host binary can silently contradict a new client.
- When an engineer turn has no host to verify against, rescope the acceptance criteria and split the host-dependent half explicitly instead of leaving the turn to end without a handoff. The split to #1343 is the pattern worth repeating.
- The reviewer's observation that `codexPathFinding` counts only distinct `codex` binaries, not a lone stale `codex-code-mode-host` beside one `codex` on PATH, is a durable edge case. If tightened later, it should carry a test; for now it is a known trade-off, not a defect.

## Follow-ups

- **#1343** (dependent, inbox, created 2026-12-10T20:24:07Z): *Human: verify Codex 0.175+ runs tools under RepoOS on the mini and certify it.* Split from #1340 because live verification needs a host with Codex 0.175+; the engineer machine had 0.160. Steps include updating RepoOS on the mini to a build containing #1340 and running the probe.
- The reviewer's suggestion for explicit code-mode-host version pairing when only one `codex` binary is present was **not filed** as a task; it remains a suggestion, not tracked work.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
