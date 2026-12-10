---
task: "1326"
pass: 4
at: "2026-12-10T07:13:20.015Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/landing-page-must-be-readable-without-ja
state: ok
tree_identity: "fc3c3329f:fc3c3329f0"
---
## Verdict
`needs some work` — `index.md` joins inline text across element boundaries ("Built withRepoOS"), and its tests lock that defect in.

## Relevance
`still relevant` — production still serves the overview stub without the "Built with RepoOS" section, so the fix is needed.

## Evidence
None. Both handoff captures (phone and desktop `/`) are non-blank and show the hero in the normal design. Neither shows the "Built with RepoOS" section, and there is no no-JavaScript capture. The captures are from `fc3c3329f`, and the only later commits are bookkeeping, so they are current.

## Bugs
- **Class: inline whitespace trimmed at element boundaries** — `landing/ssr-markdown.ts` `visit()` trims every text node, so spaces beside `<a>`, `<span>` and `<strong>` disappear. Shipped `landing/dist/index.md` contains "Coming soon[Read the guide →]", "merge.RepoOS puts" (`App.vue:782-783`), "RepoOS.The board above" (`App.vue:698-699`) and "QWhere does the data live?" (FAQ `<summary>`). I reproduced it directly: `<p>Built with <strong>RepoOS</strong>, shipped.</p>` gives "Built withRepoOS, shipped." The round-3 claim that block joining and link spacing already handle today's output is false.
- **Class: block children flattened in list items** — `landing/ssr-markdown.ts` `ol`/`li` emits "1. 01" followed by "### Write the task" inside the item (`dist/index.md:151-152`). `src/ui-app/tests/landing-ssr-markdown.test.ts` asserts this exact shape as the expected output.
- **Class: worker branch not registered in run_worker_first** — the new `/index.html` branch in `landing/worker.ts` is unreachable because `/index.html` is absent from `landing/wrangler.jsonc` `run_worker_first`. The unit test calls the handler directly, so it passes anyway. The pre-existing `/for-clients` rewrite has the same registration gap; its production behaviour is unverified.

No further findings of this class were found after grepping: `landing/ssr-markdown.ts`, `landing/dist/index.md`, `landing/src/App.vue` (inline `span`/`strong`/`a`/`dd`/`details`), `landing/worker.ts`, `landing/wrangler.jsonc`, `src/ui-app/tests/landing-ssr-markdown.test.ts`.

Verified fixed from earlier passes: `/for-clients` is prerendered and listed in the sitemap; `check-deployed.ts` merges headers so the probe carries the UA; the global `.(Uppercase)` split is gone (`Node.JS` test passes); `/` HTML and negotiated Markdown send `Vary: Accept`; the build asserts `index.md`, `robots.txt` and `sitemap.xml`; `prerenderPlugin` sets `root: landingRoot`, so it no longer depends on cwd. Still open and human-gated: Cloudflare settings, with #1328 present on main.

## Edge cases
- The client calls `mount()`, not hydrate, so prerendered markup is replaced on load. Entrance animations or theme may flicker for returning visitors. Not browser-verified.
- The spec says five catalogue entries; `App.vue` has six (WifiPic). The engineer kept all six, which is correct, but the spec should be updated.
- No dashboard evidence exists for the Cloudflare checks. The investigation doc says so plainly.
- No bare `node`, `npm` or `npx` in the diff; `check-deployed` runs under `bun`.
- The server's landable preflight shows only the task-file WARN. I did not re-run it.

## Could not verify (environment)
- Production curls, `bun run check-deployed` against the deployed Worker, and the Cloudflare dashboard (not authorized here).
- `landing/dist` was not rebuilt. I read the 15:08 output and reproduced the defect from source.

## Suggestions
- Fix the serializer in one pass: keep single spaces between inline siblings, emit `li` block children as indented text, and add fixtures for the `App.vue` shapes (`span` before text, `strong` mid-sentence, `summary` marker, `ol` steps).
- Assert "Built withRepoOS" and "RepoOS.The" are absent in the build check and in `check-deployed`.
- Register `/for-clients` in `run_worker_first`, or drop the dead `/index.html` branch.
- Add a no-JS or Built-with-section capture before sign-off.

## Verdict
`needs some work` — `index.md` joins inline text across element boundaries ("Built withRepoOS"), and its tests lock that defect in.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-10T07:10:55.253Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

