## TL;DR

RepoOS Hub now integrates Sparkle 2 for update checks and signed appcast generation in stable releases. Final review verdict: **good to go**. Production key provisioning and real-Mac update validation remain in held human task #1365.

## Outcome

The Hub embeds Sparkle, offers a **Check for Updates…** menu item, and uses a signed appcast hosted as a GitHub Release asset. The release workflow generates and verifies the appcast against the finished DMG and the public key embedded in the app. Prerelease build versions now sort below their corresponding stable versions, and the local app launches with the Sparkle framework available.

Final review verdict was **good to go**. Production signing credentials, notarized release validation, and real-Mac update-flow evidence are not complete; they are assigned to #1365.

## Process stats

- Development rounds: 2. Review rounds: 5.
- Wall-clock from task creation to done: **76 days, 5 hours, 45 minutes, 14 seconds**, based on the recorded creation and done timestamps.
- Engineers: Codex with gpt-6.1-terra and gpt-6-luna; the engineer session also switched to GitHub Copilot with gpt-6-luna. An OpenCode session used opencode-go/deepseek-v4.1-flash. Engineer sessions crashed or errored and resumed; exact restart count is not recorded.
- Reviewers: Codex with gpt-6.1-terra and gpt-6-luna. Routing sessions used Model router (jev). Debugger sessions used opencode-go/deepseek-v4.1-flash.
- Recorded engineer session token totals: 43,462,355 and 76,859,109; session token accounting is duplicated across several resumed entries, so a reliable aggregate is not recorded. Reviewer sessions recorded 131,366, 167,311, 132,612, and 192,300 tokens; a reviewer token count is not recorded for every review pass. Total cost: not recorded.
- Close-out gate completed in 284 seconds.

## What went wrong

- The first review found prerelease builds could share the stable release’s build version, preventing Sparkle from recognizing the stable update. The release workflow now uses a shared version helper and tests it with Sparkle’s comparator.
- Reviewers initially lacked concrete native-menu evidence. A local build exposed a missing framework runpath; after fixing it, the app launched and the menu item was observed. It was disabled because no public key was provisioned.
- A UI smoke check timed out waiting for fixture task 9001. A later scoped check passed, including smoke checks.
- Engineer sessions exited without handoff, hit provider quota limits, or failed to resume a Copilot session. Handoff attempts also hit server-side finalization timeouts, and one was blocked because the engineering report draft was missing. The task ultimately closed successfully.
- Review also found an accidental `default.profraw` artifact; it was removed before the final good-to-go verdict.

## Learnings

- Sparkle update ordering depends on `CFBundleVersion`; preserve prerelease ordering in the production version helper and test it against Sparkle’s comparator.
- Verify appcast signatures against the final DMG after stapling, since later archive changes invalidate the signature.
- Keep production key provisioning and real-device update evidence separate from code-level integration. The release runbook is in `docs/macos-hub-release.md`; future durable workflow guidance belongs in `docs/` or `AGENTS.md`.

## Follow-ups

- #1365 — Human task to provision the production Sparkle key, validate the credential-dependent release, and provide real-Mac update-flow evidence.

<!-- repoos:generated-changes -->
## Changed files

- D default.profraw: +0 / −0
