## TL;DR

Task 1302 gave the Mac Hub quiet automatic update checks: one about five seconds after launch, then every 24 hours, plus a catch-up check when the Mac wakes and a check is overdue. A newer stable release now produces one macOS notification per version (when the Native notifications setting and macOS permission allow it), a `NEW` badge on the sidebar Settings control and a dot on the tab-strip control, and a VoiceOver announcement; both controls open the existing Settings update card and download action. Nothing is downloaded or installed automatically. Review pass 2 returned `good to go`; the branch merged as `8cbb695f08293706fa319f631a43a31c0babfb1e` and the release step reported `success`.

## Outcome

The update checker moved out of `HubSettingsView`'s local SwiftUI state and into `HubAppState`, so launch checks, wake checks, the Settings window and both navigation controls share one checker, one cache and one published result. A new `HubUpdateScheduler` starts from the main app scene, waits five seconds before its first request so launch is not delayed, stores the last automatic attempt in `UserDefaults`, checks every 24 hours, and observes `NSWorkspace.didWakeNotification` to catch up when the deadline passed during sleep. The attempt timestamp is written before the network await, so an offline machine does not retry on every wake but can retry the next day. Due-time and once-per-version decisions live in small policy helpers that are unit tested without sleeping or contacting GitHub.

The existing six-hour result cache and `HubUpdateCheck` evaluation are reused, so only stable releases are offered and malformed responses, rate limits and transport failures stay silent. Transient failures are not cached, and a previously confirmed update is retained through a failed refresh by `retainingConfirmedUpdate`. The sidebar shows a compact `NEW` badge and the tab strip a dot only for `.available`; the decorative marks are hidden from accessibility children while each Settings control's label announces the available version. Notification taps carry a dedicated `userInfo` marker that routes to Settings. The delegate checks the saved Native notifications preference and current macOS authorization before delivery, and persists the version only after `UNUserNotificationCenter` accepts the request, so a denied or failed delivery does not suppress a later retry. The marker is independent of notification permission.

Tests cover scheduling boundaries, once-per-version notification deduplication and preservation of a confirmed update through a transient failure. `user-docs/macos-hub.md` and the checker's stale "on demand only" source comment were updated. Review pass 2 confirmed the diff matched the acceptance criteria; the close-out gate completed in 1070s and the task moved to `done` with `release:success` at 2026-11-29T09:04:52Z.

## Process stats

- **Engineering rounds:** 2, both `codex` / `gpt-6-luna` (round 1 handoff 2026-11-29T08:38:53Z, round 2 handoff 2026-11-29T08:44:48Z).
- **Review passes:** 2, both `cursor` / `composer-2.5`. Pass 1 at 2026-11-29T08:39:32Z returned `needs some work`; pass 2 at 2026-11-29T08:45:30Z returned `good to go`. Reviewer session elapsed times were 37s and 40s.
- **Routing:** 2 sessions, `Model router (jev)`, model `unknown`, 0s each.
- **Tokens and cost:** engineer session recorded 17,270,994 tokens; cost not recorded. Reviewer and routing tokens and costs are not recorded.
- **Wall-clock:** created 2026-11-29T07:55:53Z, activated 2026-11-29T08:28:58Z, done 2026-11-29T09:04:52Z — 1h 8m 59s from creation, 35m 54s from activation.
- **Engineer session:** one session recorded, started 2026-11-29T08:29:00Z, elapsed 866s. That record does not extend to the round-2 handoff, so total engineer wall-clock is not recorded.
- **Close-out:** gate completed in 1070s at 2026-11-29T09:04:47Z; status recorded `done` five seconds later.
- **Restarts/swaps:** none recorded. An override (`cli_override`, `model_override`) was logged at 2026-11-29T08:28:54Z before the task moved to `ready`.

## What went wrong

- **Review pass 1 found a marker-erasing bug.** `HubSettingsView` wrote `.checking` into the shared `hubUpdateResult` before awaiting a manual refresh, so a failed refresh left the shared result as `.checking` rather than `.available` and the sidebar/tab markers and VoiceOver labels disappeared. Round 2 removed that shared write (the Settings button already had a local busy state), introduced `retainingConfirmedUpdate`, and added a regression test proving `.available` survives a transient failure.
- **First XCTest build failed to compile.** The wake-observer task was missing an `await`; adding it resolved the build failure.
- **`just macos-test` is broken before Xcode starts.** Its shell uses `set -u` while referencing a recipe variable as an unset shell variable, so the recipe exits early. The engineer ran the equivalent `xcodebuild` test command directly with derived-data and result-bundle paths under the worktree; the full Hub XCTest suite passed before and after the review fix.
- **First `repoos check` tripped the worktree-drift guard.** Xcode had created local `.build/` result bundles. Those generated artifacts were removed and `REPOOS_CHECK_CHANGED=main repoos check` was rerun against the final source; it passed, including the docs build.
- **CTO nudge was held, not a failure.** At 2026-11-29T08:44:31Z the nudge was held because the handoff gate was already running.
- **Live device behavior was not exercised.** No real notification permission prompt and no real post-sleep wake were tested manually; scheduling policy and once-per-version behavior are covered by unit tests, while macOS owns actual delivery and wake events at runtime.

## Learnings

- **Keep progress state local to the control that starts the work.** App-wide published update state should represent only definitive results, or a failed refresh in one view can erase a confirmed result everywhere. This belongs as a short convention note in `docs/agent-ui-and-preview-conventions.md` or an inline comment on `HubAppState`.
- **Separate "update known" from "notification delivered."** The preference and authorization gate only the notification; the confirmed update drives the marker. Persist delivery success rather than intent so a denied or rejected notification can be retried later.
- **One app-lifetime owner beats parallel checkers.** Sharing the checker through `HubAppState` avoided split caches and competing representations of update state.
- **Pure policy helpers make time boundaries testable.** Due-time and deduplication logic are tested without sleeping or hitting the network.
- **Xcode artifacts need to stay out of the worktree.** Derived data or `.build/` result bundles trip the drift guard; clean them or write them outside the tree before `repoos check`. Worth a line in `docs/agent-debugging-and-incidents.md` alongside the `just macos-test` `set -u` recipe defect, which is unfiled tooling debt.

## Follow-ups

None filed. The broken `just macos-test` recipe and the unexercised live notification-permission and post-sleep wake path were noted in the round reports, but no follow-up task id is recorded.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
