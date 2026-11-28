## TL;DR

`repoos servers` now groups local output into **Running**, **Inactive** and **Stale**, using a live service-status check rather than the saved `status` field. Inactive projects are matched to installed services by root, services whose root no longer exists are hidden, stale registry entries collapse into one counted line with the `--prune` hint, and `--json` stays registry-only so tailnet discovery never mistakes a stopped install for a running server. The test fixture that leaked `repoos-sop-*` entries into the real registry is isolated. The task reached `good to go` on review pass 7 and landed as `bb56c499d723eb8d0073fb01a7d3712e5565bc64`.

## Outcome

The shipped change updates `src/commands/servers.ts` to present three local text groups. Running rows continue to come from the validated server registry. Inactive rows come from installed services in `~/.repoos/services.json`, checked live through the existing service manager (`listServices()` / `getServiceStatus(root)`) instead of trusting the persisted service status. Root matching prevents a project appearing in both Running and Inactive, and a service whose root has disappeared is not shown as a normal Inactive project.

Invalid registry entries are no longer printed with the same visual weight as real servers; they are folded into a single Stale summary containing the count and the `repoos servers --prune` hint.

The `--json` path deliberately remains unchanged: it serializes only the same validated registry rows as before. This preserves backward compatibility for tailnet discovery, which falls back to `repoos servers --json` over SSH and must interoperate with older and newer peers. Inactive services are not added to that payload, so they cannot be reported as running servers.

The test leak was traced to `src/ui-app/tests/server-owned-preview.test.ts`. Unlike port-zero fixtures, that test starts a real RepoOS server on a reserved port, which registers itself normally. The test now points `REPOOS_SERVERS_REGISTRY_DIR` at a temporary directory for the server’s lifetime and removes it during cleanup, restoring any previous environment value.

`user-docs/cli.md` documents the three groups, live-status classification, missing-root behaviour, and the stale prune hint. The final review verdict was `good to go`; close-out completed in 1195s and the release reported `release:success`.

## Process stats

- **Created:** 2026-11-28T17:31:37Z
- **Done:** 2026-11-28T22:31:44Z
- **Wall-clock start to done:** 5h 0m 7s
- **Engineering rounds:** 1 recorded engineering round
- **Review passes:** 7 — pass 1 `needs some work`, passes 2–6 failed without a usable report, pass 7 `good to go`
- **Close-out gate:** completed in 1195s

Agents and models:

| Role | Agent | Model | Recorded activity |
| --- | --- | --- | --- |
| Engineer | codex | gpt-6-luna | 2897s elapsed; 18,922,160 tokens; session ended errored |
| Reviewer | cursor | composer-2.5 | 7 passes; pass 1 33s, pass 2 1s, pass 3 1s, pass 4 0s, pass 5 947s, pass 6 905s, pass 7 43s |
| Router | Model router (jev) | unknown | 0s each, finished |
| Debugger | opencode-go/deepseek-v4.1-flash | deepseek-v4.1-flash | one 5s finished session; one 83s session errored |

Costs were not recorded for any role. Review token counts were not recorded. The engineer was restarted once by the watchdog; reviewer passes 2–7 were automatic or human-triggered retries rather than a model swap, and no reviewer model change is recorded.

## What went wrong

- **Engineer restart:** at 17:53:19 the watchdog restarted the engineer because a queued message had waited 3m with no live process. A CTO nudge at 17:50:22 was held because an undelivered message was already queued. The queued message was delivered on restart.
- **Review pass 1 found missing tests:** the reviewer accepted the grouping and registry isolation but marked the change `needs some work` because `servers-command.test.ts` never exercised the new local text path, root dedup, missing-root filtering, or the registry-only `--json` contract. The tests were added before the next handoff.
- **Engineer session exited with an error:** the codex session ended with `rmcp::transport::worker: worker quit with fatal: Transport channel closed` after an HTTP request to `https://chatgpt.com/backend-api/ps/mcp` failed, at 2026-11-28T18:31:44Z. The recorded session elapsed 2897s and consumed 18,922,160 tokens; cost was not recorded.
- **Review passes 2–4 failed on DNS:** the cursor reviewer exited without output because `api2.cursor.sh` could not be resolved (`getaddrinfo ENOTFOUND api2.cursor.sh`). These produced no usable reports and exhausted automatic retries, leaving the task needing human input.
- **Review passes 5 and 6 timed out:** each ran roughly fifteen minutes without producing a report (947s and 905s recorded). The second retry also failed, and the task was marked `needs_input` with the guidance to raise `review.timeoutMinutes` or choose a faster reviewer model.
- **Human recovery was required twice:** `hello@repoos.org` cleared the review-failed `needs_input` state at 20:43:05 and again at 22:02:31. Review pass 7 then returned `good to go` in 43s.
- **Debugger network failure:** one debugger run errored after 83s with `getaddrinfo ENOTFOUND opencode.ai`; a later debugger run finished in 5s.
- **Formatting gate:** the first scoped check compiled and ran changed-path tests but failed local formatting. Running `bun run fmt` and repeating `REPOOS_CHECK_CHANGED=main repoos check` passed build, tests, formatting, lint, contrast audit, UI smoke and user-docs checks. The successful run covered 130 tests across seven changed-path suites plus the timing suite.
- **Shots skipped:** both handoffs recorded shots as skipped because no docs shot was declared. No UI verification applied.

## Learnings

- **The server registry and installed-service catalog answer different questions.** The registry describes server processes that have registered; `services.json` describes configured launch services. `repoos servers` can join them by canonical root for human-readable output while leaving the registry as the only source for JSON and tailnet discovery. Mixing them during collection would silently change a script-facing contract.
- **Persisted service status is not trustworthy for presence.** A saved `status: "running"` can survive with nothing listening. Reusing the service manager’s live status check avoids a second port probe with different semantics and handles reload orphans consistently with `repoos service list`.
- **Any test that starts a real RepoOS server on a reserved port must isolate the registry.** Port-zero fixtures are naturally excluded, but a reserved-port server behaves like a user server and writes to `~/.repoos/servers/` unless `REPOOS_SERVERS_REGISTRY_DIR` is overridden. This belongs with the testing guidance for server-owned preview fixtures, ideally in `docs/agent-ui-and-preview-conventions.md` or the related incident notes, so future integration tests do not recreate fixture residue.
- **DNS outages look like reviewer failures, not code failures.** Quick `ENOTFOUND` exits and silent 15-minute timeouts both surfaced as “no usable report.” The server’s own guidance — raise `review.timeoutMinutes` or choose a faster reviewer model — is the right first response; retrying blindly burns wall-clock.
- **Presentation-layer changes are the safe way to expand a CLI without breaking older peers.** Keeping the new groups out of `--json` preserved compatibility with older and newer RepoOS versions on either side of the SSH fallback.

## Follow-ups

None recorded.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
