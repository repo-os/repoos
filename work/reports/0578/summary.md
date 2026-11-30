## TL;DR

#0578 made Developer ID code-signing optional in the RepoOS Hub release pipeline. When both `MACOS_CERTIFICATE` and `MACOS_CERTIFICATE_PASSWORD` are set, CI imports the pair into an ephemeral keychain under `RUNNER_TEMP`, derives the signing team from the imported identity, builds Release with manual signing and the #0577 hardened-runtime entitlements, signs and strictly verifies both the `.app` and the DMG, and unconditionally removes the keychain and decoded certificate. When the secrets are absent, releases build and publish exactly as before with ad-hoc signing. Half-configured certificate pairs, and notarization credentials without a certificate, fail before anything reaches Apple. Workflow regression tests and both release docs were updated. Four review passes ended `good to go`; the branch merged as `44611a6a5b4bc86fa71a217fc1d156d2e378a048` with release status `success`. A live signature and Gatekeeper check could not be run without a real certificate; that proof stays with #1292.

## Outcome

RepoOS Hub releases now have a signed path that does not require every contributor or local build to own an Apple certificate. The release workflow gained a configuration step that records whether the certificate pair is present, then branches. On the signed path it creates a temporary keychain, imports the PKCS#12 with owner-only file permissions, finds the `Developer ID Application` identity, extracts the team identifier from that identity, and rejects a configured `APPLE_TEAM_ID` that does not match. It then builds Release with `CODE_SIGN_STYLE=Manual` and the derived team, signs the app with the entitlements file outside-in rather than relying on `codesign --deep` alone, packages the DMG, signs and verifies the DMG, and publishes a summary that labels the artifact as signed but not notarized. On the unsigned path it keeps the existing ad-hoc identity and publishing behaviour. Cleanup deletes the keychain and the decoded certificate in an `always()` step, and neither secret is printed.

The Xcode project change was deliberately small: the Release configuration's ad-hoc identity override was removed so the identity comes from CI when a certificate exists, while the local Debug setup was left intact. New assertions in `hub-workflows.test.ts` cover the optional and signed paths, paired-secret validation, the certificate-before-notarization ordering, team matching, the app and DMG signing commands, cleanup, and the summary wording on each side of the signed/unsigned branch. `docs/macos-hub-release.md` now describes the signing step, the derived-team rule, and the warning not to add `APPLE_TEAM_ID` or notarization secrets before this workflow has shipped and a signed artifact has been checked; `user-docs/macos-hub.md` distinguishes the signed-but-not-notarized distribution from the ad-hoc mode.

Final verdict: **`good to go`** on review pass 4. Close-out completed the gate in 164 s and the release stamp recorded `success`.

What is *not* proven yet: no Apple certificate or repository secrets existed in this session, and the task forbade triggering workflows, tags or releases. So no real `codesign --verify`, `spctl --assess`, notarization or CI dry-run result is claimed. The acceptance criteria explicitly replaced the original device-dependent verification list for that reason; #1292 carries the live-credential check.

## Process stats

- **Timeline:** created 2026-09-28T18:43:30Z; ready→active 2026-11-30T10:32:12Z; done 2026-11-30T13:15:10Z. Active start→done was **2 h 42 min 58 s**; creation→done was **62 days 18 h 31 min 40 s**, most of it spent in `needs_input` waiting on #0576/#0577 and the reworked acceptance criteria (body updated 2026-11-29).
- **Cycles:** four engineering handoffs (active→review at 11:02:16Z, 11:33:32Z, 12:20:19Z, 13:05:57Z) and four review passes. Two engineering reports were stored (round 1 at 11:02:15Z, round 2 at 13:05:56Z); the round-2 report covers the fixes made after passes 1–3.
- **Engineer:** agent `engineer` via `codex`, model `gpt-6-luna` (set by a CLI/model override at 10:32:07Z). One session, 7,113 s elapsed, **56,724,782 tokens**.
- **Reviewer:** agent `reviewer`, model `composer-2.5`, four sessions at 53 s, 62 s, 47 s and 37 s. Verdicts: `needs some work`, `good to go`, `needs some work`, `good to go`. Reviewer token counts and costs are not recorded.
- **Routing:** four routing sessions (`Model router (jev)`, model unknown) at 0 s, 0 s, 1 s and 0 s; no token or cost data.
- **Cost:** not recorded for any session.
- **Restarts:** one watchdog restart of the engineer at 11:16:18Z.
- **Close-out gate:** 164 s, completed 13:13:19Z.
- **Shots:** skipped on all four handoffs — "Docs site skipped: no docs shot declared".

## What went wrong

- **Round 1 formatting failure:** the first scoped check failed on formatting in the new TypeScript workflow assertions. Running the repository formatter and re-running the check passed; no code change was involved.
- **Review pass 1 — wrong skip summary:** when no notarization secrets were present, the job summary always said the DMG *was* Developer ID-signed, including the ad-hoc path. The workflow test asserted the same static sentence, locking the wrong wording in. Fixed by branching the summary on `steps.signing.outputs.signed` and by asserting each message inside its own branch rather than asserting both strings exist somewhere.
- **Review pass 2 → back to active:** pass 2 returned `good to go`, and the activity log then records review→active at 11:39:30Z with no stated reason. Pass 3 ran against a HEAD whose only change since pass 2 was the review-2 bookkeeping commit, and found a genuine regression.
- **Review pass 3 — team ID not propagated:** the branch had dropped the Notarize step's direct `APPLE_TEAM_ID` secret binding, but the signing step wrote the resolved team to `$GITHUB_ENV` only when the secret was empty. With a matching `APPLE_TEAM_ID` plus notarization credentials, validation passed and notarization could still fail as an incomplete credential set. Fixed by always exporting the validated identity team; the test now guards the unconditional export and against reintroducing the shadowing binding.
- **Failed handoff and worktree friction:** the round-2 report records an earlier handoff failing during the snapshot step because `git status` exceeded its time budget, a later "changed check inputs" handoff failure, and a commit attempt reporting an existing worktree index lock. Each was resolved by re-running the check/commit on the live worktree; when the lock was investigated, no lock file and no Git process were present.
- **Stalls and nudges:** the CTO held a nudge at 11:01:11Z while the handoff gate ran, held another at 11:16:11Z because a message was already queued, and at 11:51:12Z sent a completion reminder after 5 min without worktree activity. The watchdog restarted the engineer at 11:16:18Z because a queued message had waited 3 min with no live process. At 11:55:35Z the turn was ended deliberately so a message queued four minutes earlier could be delivered. Another CTO nudge at 12:51:12Z was held for the running handoff gate.

No flaky gate results were recorded; the only check failures were the formatting miss and the input-mismatch handoff.

## Learnings

- **A signing identity is the authoritative source of the team ID.** `APPLE_TEAM_ID` is needed for notarization and should be validated against the certificate, not required for signing. This is now written into `docs/macos-hub-release.md`; keep it there rather than rediscovering it.
- **Values published to `$GITHUB_ENV` need one owner.** Writing the resolved team only in the "secret absent" branch silently broke the "secret present" path. The durable rule — resolve once, export unconditionally on every successful signed path — belongs in a comment beside the signing step and in the release doc, which now cover it.
- **Assertions on prose must be tied to control flow.** Two "these strings exist" checks would pass even if a signed and ad-hoc message were swapped; branch-anchored assertions catch it. Worth carrying into `docs/agent-workflow-rules.md` testing guidance if workflow tests keep growing.
- **"Not notarized" is not one state.** Ad-hoc and Developer ID-signed-but-unnotarized artifacts fail differently on a user's Mac, so the CI summary and the release checklist have to name which one applies. The docs now make maintainers check the signing state alongside the notarization label.
- **Optional signing belongs in CI, not project defaults.** Passing identity, style and team as build arguments keeps local builds certificate-free while still letting CI sign. The project change (removing the Release ad-hoc override only) is the template for future optional-capability wiring.
- **Credential combinations should be validated before submission.** The workflow now refuses half-configured pairs and notarization secrets without a certificate before `notarytool` runs, which is the pattern any future Apple-facing step should follow.

## Follow-ups

None filed by this task. Live verification with a real certificate, `codesign`, `spctl` and notarization remains with #1292; #0577 (hardened runtime and entitlements) was the completed dependency.

Two reviewer suggestions were left unfiled: add `spctl --assess --type exec` for the signed `.app` in CI once #1292 has secrets (today CI only runs `codesign --verify --deep --strict`), and restore the runner's keychain search list after the `always()` cleanup on non-ephemeral macOS runners.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
