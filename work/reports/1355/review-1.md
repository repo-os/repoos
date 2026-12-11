---
task: "1355"
pass: 1
at: "2026-12-11T16:10:15.548Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/detect-coding-agents-installed-through-n
state: ok
tree_identity: "cef437b30:5f26c50ed5"
---
## Relevance
still relevant — Base does not detect agents outside PATH.

## Evidence
The screenshot shows the correct Agents route and no console errors, but all visible agents are missing; it does not demonstrate the new path hint. The report’s source tree matches the implementation.

## Bugs
- **Class: Fallback resolution** — `detect.ts` finds `opencode2` outside PATH, but `agents.ts` launches only `opencode`. Model discovery (`core/models.ts`), model tests, certification, and Crush/Kiro session probes also still use PATH-only resolution.
- **Class: Interpreter selection** — `agentBinaryEnv` prepends only the executable directory. An npm-prefix agent whose Node is under nvm still fails its `env node` shebang when Node is absent from server PATH.
- **Class: Version ordering** — `nodeManagerBins` sorts version strings without normalizing `v` or prereleases: nvm `v20` wins over mise `22`, and a release candidate can win over its final release.
- **Class: Relative PATH handling** — Both runner spawns resolve relative PATH entries against the server directory, then execute that relative path from the child’s different `cwd`; previously working commands can fail or select another executable.

No further findings of this class were found after grepping: detector aliases and prefixes, runner and probe spawns, model adapters, certification, tests, and fallback paths.

## Edge cases
The fake-home test covers nvm detection and probing, not an actual managed launch.

## Suggestions
Capture an outside-PATH installed agent so the new hint can be reviewed.

## Verdict
needs some work — Fallback launches and version selection remain inconsistent.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-11T16:08:57.618Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

