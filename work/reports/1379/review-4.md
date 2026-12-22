---
task: "1379"
pass: 4
at: "2026-12-22T07:56:43.395Z"
agent: reviewer
cli: codex
model: gpt-6.1-terra
branch: feat/hub-android-polish-clearer-tailnet-messa
state: ok
tree_identity: "23c81f383:"
---
## Relevance

still relevant — main still has the first-run discovery dead end and the older tailnet and settings presentation.

## Evidence

No handoff captures are available. The engineer recorded an emulator check of the empty state and Settings in light and dark, but not a fresh check after subsequent fixes; Add server, discovery and failure states remain unverified. The round-4 source commit matches the implementation tree apart from task and report bookkeeping.

## Bugs

- **Class: stale asynchronous save** — [App.vue](/Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/mobile/src/App.vue:247) checks whether the URL changed only *after* [app-state.ts](/Users/nick/code/nick/repoos-worktrees/feat/hub-android-polish-clearer-tailnet-messa/mobile/src/app-state.ts:178) has saved it. If the user edits the address during a successful check, the old address is silently saved while the form stays open with the new address. Back navigation also remains enabled during the check; a completion can save after leaving the form and send the user back to the picker from another screen.

No further findings of this class were found after grepping: add-server and discovery callers, validation and persistence paths, form inputs, navigation handlers, and related mobile tests.

## Edge cases

The earlier reachability classification, stale error override and paste-target findings are fixed. A persisted invalid HTTPS address still produces a tailnet message without the server name or a next step. The server reports only the task’s own bookkeeping file conflicts with main; close-out handles that conflict.

## Suggestions

Inspect Add server, its failure and Save anyway states, discovery messages, and theme swatches on an emulator in light and dark.

## Verdict

needs some work — an in-flight save can persist an outdated address or interrupt later navigation.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

