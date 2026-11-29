---
task: "0577"
pass: 1
at: "2026-11-29T13:58:09.455Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/enable-hardened-runtime-and-configure-en
state: ok
tree_identity: "c155d6403:"
---
## Verdict

`needs some work` — Release target build settings include an accidental invalid key beside the correct hardened-runtime and entitlements wiring.

## Relevance

`still relevant` — Main still needs Release hardened runtime and a checked-in entitlements plist before notarization can succeed (#1292).

## Evidence

None

## Bugs

- **Class: invalid Xcode build setting key** — `macos/RepoOSHub.xcodeproj/project.pbxproj` RepoOSHub target Release (`A00000000000000000000071`) sets `ALWAYS_SEARCHED_USER_PATHS` instead of Apple’s `ALWAYS_SEARCH_USER_PATHS` (introduced in the same hunk as `ENABLE_HARDENED_RUNTIME`). Xcode ignores unknown keys, so builds likely still pass, but Release no longer explicitly carries the intended setting.

No further findings of this class were found after grepping: `macos/RepoOSHub.xcodeproj/project.pbxproj` (all `ALWAYS_SEARCH_*` keys), full `macos/` tree, branch `git diff main...HEAD`.

## Edge cases

- Acceptance “launches and loads a server page” was not exercised here; engineer report matches that gap and points to human task #1292. Code path looks sound; runtime behavior under hardened runtime remains unproven until someone runs that smoke test.
- `get-task-allow` on ad-hoc builds is expected and not in the checked-in plist; Developer ID Release should omit it.
- If a server page fails only under hardened runtime, JIT/library-validation entitlements may be needed after a repro—not preemptively added here.

## Suggestions

- Revert Release to `ALWAYS_SEARCH_USER_PATHS = NO` when fixing the typo (match Debug `A00000000000000000000070` and project Release `A00000000000000000000075`).
- Optional: add `RepoOSHub.entitlements` to the Xcode project file group so it appears in the IDE; `CODE_SIGN_ENTITLEMENTS` path alone is sufficient for CI/build.
- Record launch-and-load results on #1292 before treating that acceptance line as fully closed.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

