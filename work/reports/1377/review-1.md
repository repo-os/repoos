---
task: "1377"
pass: 1
at: "2026-12-18T10:52:10.239Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/native-android-hub-redesign-compact-serv
state: ok
tree_identity: "2ff5b8721:"
---
## Verdict
`needs some work` — Find servers hides its results and messages inside a plain `<template>` that browsers do not render.

## Relevance
`still relevant` — the shared mobile Hub redesign is still needed and matches the current `mobile/src/` structure.

## Evidence
None

## Bugs
- **Class: template-wrapper rendering** — `mobile/src/components/TailnetDiscoveryView.vue`: the nested plain `<template>` compiles to a real native `<template>` element (confirmed in the built render as `createElementBlock("template")`), which is not rendered. Discovery messages, errors, the results `<ul>`, failure `<details>`, and the empty hint never appear. All attached captures show this defect: the radar card is followed by blank space while the disabled "Select servers to add" button remains, so completed discovery cannot show or select results. Remove the wrapper or use a directive/fragment, and verify a rendered result in Playwright.
No further findings of this class were found after grepping: nested `<template>` wrappers across `mobile/src/components/*.vue`, `mobile/src/App.vue`, and compiled `mobile/www/assets/*.js` (only `TailnetDiscoveryView.vue` has a plain nested wrapper).

## Edge cases
- `discoverTailnet` with `?fixture=discover` now sets status `"loading"` and returns, so the fixture never settles and cannot exercise results, empty, or error states.
- `App.vue` applies `?theme`/`?appearance` through `setDesignTheme`/`setAppearanceMode`, which persist to Preferences/localStorage and mutate dev preferences after a screenshot run.
- Edit-server mode no longer renders a Cancel button (only header back); paste silently does nothing when clipboard access is denied or empty.

## Suggestions
- `mobile-server-list.test.ts` reads `mobile/src/style.css` via `process.env.PWD`; sibling tests resolve relative to `__dirname`/`import.meta.dirname`.
- Add a visibility assertion for `.discovery-list` / `hub-tailnet-result`; jsdom `querySelector` traverses nodes inside a native template, so current component tests pass despite the bug.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

