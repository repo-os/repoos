## TL;DR

Hub Settings now has one installed-version card — version, build, short commit, build date/time, relative age, and the existing update status and actions — and Settings checks for updates quietly when it opens with no cached result. A one-click sun/moon control beside Settings switches the Hub shell between light and dark in both the sidebar and tab-strip layouts, persisting across launches. Build metadata is stamped into local and CI/release builds, falling back to `Unknown` rather than failing. One engineering round, one review pass, `good to go`; landed as `6cfde93b07e109ae921964eea1c49168b8a13d2d`.

## Outcome

The task replaced scattered version text in the Hub's "Updates" and "About" areas with a single Version section in Hub Settings. That card shows the bundle version and build number, the short source commit, the commit timestamp the app was built from, and a relative age ("3 days ago"), alongside the existing **Check for Updates** and download actions.

The commit and commit date are now carried in two new `Info.plist` keys. Both default to `Unknown` in the Xcode project, so a plain Xcode build still succeeds and shows understandable text; the macOS workflow derives the short commit and ISO-8601 committer date from the checked-out commit and passes them to debug, test and release builds, and `macos/README.md` documents the same for local command-line builds. Missing or malformed metadata parses defensively to `Unknown`.

Update behaviour changed as the task asked: opening Settings shows a cached result immediately when one exists, and otherwise starts a check using the existing checker. Failures are quiet, are not cached, and remain retryable with the button; the six-hour cache for definitive results is unchanged, and the Hub still never downloads or installs an update on its own.

The appearance shortcut reuses the existing `HubAppState.updateHubAppearance` mutation, so the choice persists in the global preference document and drives only the native Hub shell — no server web view receives a new appearance value. A small pure helper resolves `System` against the current macOS interface style at click time and returns the opposite concrete choice, so the first click from System always changes what is showing. The System / Light / Dark picker in Settings still reflects the result. Both layouts use the same accessible label and help text.

Tests cover the unknown-metadata fallback, timestamp and relative-age formatting, and switching from both explicit and System modes. `user-docs/macos-hub.md` documents the card, the automatic first check, retry behaviour and the quick switch. `repoos.toml` was not changed.

**Final verdict: `good to go` on review pass 1, relevance `still relevant`, no bugs found.** Close-out gate completed in 1066s and the task finished with `release:success`.

## Process stats

- **Engineering rounds:** 1 (round 1, 2026-11-29T08:02:00.669Z, agent `codex`, model `gpt-6-luna`).
- **Review passes:** 1 (pass 1, 2026-11-29T08:02:58.763Z, state `ok`, verdict `good to go`).
- **Wall-clock start to done:** created 2026-11-29T07:53:04Z, done 2026-11-29T08:24:55Z — 31m51s.
- **Engineer session:** started 2026-11-29T07:53:27.207Z, elapsed 490s, 2,669,149 tokens, cost not recorded.
- **Reviewer session:** agent `reviewer`, model `composer-2.5`, started 2026-11-29T08:02:03.026Z, elapsed 56s, tokens not recorded, cost not recorded.
- **Routing session:** "Model router (jev)", model `unknown`, started 2026-11-29T08:02:01.376Z, elapsed 0s.
- **Overrides:** `cli_override` and `model_override` recorded at creation (2026-11-29T07:53:20Z).
- **Restarts or model swaps:** none recorded.
- **Close-out:** gate completed in 1066s; merged as `6cfde93b07e109ae921964eea1c49168b8a13d2d`.
- **Total cost:** not recorded.

## What went wrong

No crashes, stalls, failed handoffs, restarts or flaky gates were recorded. The friction was in the native test suite and in verification coverage:

1. **A timestamp formatting test failed on invisible punctuation.** The assertion expected an ordinary space before "PM"; Foundation emitted a narrow no-break space in its localized time string. Resolved by asserting the visible date and the relative age independently instead of matching locale punctuation byte-for-byte. The full native Xcode test suite then passed.
2. **A fixture had the wrong expected hour.** The first native test run caught an assertion that assumed a different hour than the fixture, which represented noon UTC. The assertion was corrected.
3. **No screenshot was captured.** The checkout has no configured native-app shot target; the existing screenshot command targets managed web previews and cannot accurately capture a native settings window. Rather than declare a misleading web shot, the task recorded `shots: skipped — Docs site skipped: no docs shot declared`. The reviewer accepted this as expected for a native-only change.
4. **Two behavioural notes surfaced in review as edge cases, not defects.** The in-memory update cache resets on relaunch, so the first Settings open after launch may hit the network by design; and because the settings window is reused, a failed check's `@State` is not reset on reopen, so the failure stays visible until retry — consistent with "failures stay quiet and retryable", but worth knowing.

The scoped `REPOOS_CHECK_CHANGED=main repoos check` passed, including formatting, lint, build, scoped tests and the docs build, and the native macOS Xcode tests passed locally.

## Learnings

- **The Hub's appearance preference is already the right persistence and isolation boundary for a global shell theme.** A shortcut does not need its own storage or a new appearance channel; routing through `HubAppState.updateHubAppearance` gives persistence and keeps server web views untouched for free.
- **"System" is a mode, not a colour.** Resolving the current OS appearance at click time and persisting the opposite as an explicit Light/Dark choice is what makes the first click always visibly change something. Worth keeping as the pattern for any future global toggle.
- **The update checker already had the right six-hour and retry semantics;** the missing piece was letting Settings initiate a fetch only when its cache is empty or stale. Prefer changing the caller over adding parallel cache rules.
- **Localized Foundation date output can contain Unicode spacing characters.** Assert semantic display content (date, relative age) rather than exact punctuation in tests. This is a general native-testing lesson; it belongs beside the macOS testing notes in `macos/README.md` or `docs/` rather than only in this report.
- **Native-only UI has no managed shot path here.** The existing `repoos shot` target captures managed web previews, so native macOS windows are declared `shots: skipped`. If native verification becomes routine, that limitation deserves a line in `docs/agent-ui-and-preview-conventions.md`.
- **Reused SwiftUI windows retain `@State` across reopen.** Relevant any time a settings view shows transient status.

## Follow-ups

- **#1302 — Mac Hub: tell me when a new version is available** (dependent, inbox, created 2026-11-29T07:55:53Z). #1301 only checks when Settings is opened, which still requires the person to go looking; #1302 adds a macOS notification and a visible marker when a newer stable Hub is released.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
