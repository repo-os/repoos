---
task: "1326"
pass: 3
at: "2026-12-10T00:18:43.528Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/landing-page-must-be-readable-without-ja
state: ok
tree_identity: "a43d10279:41286adfff"
---
## Relevance
`still relevant` — the no-JavaScript stub on `/` was a real defect, and the Markdown, robots and sitemap routes are still needed.

## Evidence
None

## Bugs
- **Class: JS-only shell behind a crawler-facing link** — `landing/for-clients/index.html:42` is an empty `<div id="app"></div>`. `vite-plugin-prerender.ts` transforms only `landing/index.html`, so `/for-clients` has no no-JS content. `index.md` still carries the CTAs from `App.vue:271` and `App.vue:431`, which link to it, so an agent following the Markdown lands on an empty page. The prior pass's fix removed `/for-clients` from `sitemap.xml` rather than prerendering it, and `check-deployed.ts` does not probe it. The sitemap now lists only `/`, which misses the "sitemap lists the live pages" criterion.
- **Class: object-spread overrides headers** — `landing/check-deployed.ts:28-31`: `headers: { "User-Agent": ua, … }` is followed by `...init`, and `init` carries its own `headers`. The `Accept: text/markdown` probe on `/` therefore sends no crawler or browser User-Agent. The UA comparison for the Markdown negotiation is never performed, despite the probe claiming it.

No further findings of this class were found after grepping: `landing/check-deployed.ts`, `landing/worker.ts`, `landing/vite-plugin-prerender.ts`, `landing/vite.config.ts`, `landing/*.ts`, `landing/for-clients/`, `landing/public/sitemap.xml`, `landing/src/App.vue`, `landing/wrangler.jsonc`.

## Edge cases
- No engineering report covers `fefe08d84` or `a43d10279`; the only report is for `41286adff`. Its claim that the sitemap includes the client page is false at HEAD.
- Handoff captures are STALE for `a43d10279`. They show the hero only, with no "Built with RepoOS" cards.
- Production `/index.md` returns 404. This is expected before deploy, not a defect.
- `ssr-markdown.ts` `.replace(/\.([A-Z])/g, ".\n\n$1")` runs over the whole output, including URLs, inline code and bash blocks. It is clean for today's `App.vue` text but would corrupt future content such as `Node.JS`.
- Ordered "How it works" items render as `1. 01` followed by `### Write the task`, which is noisy but not broken.
- `merge-tree` conflicts only in `work/1326-…md`, which the server already marked WARN. No source conflicts.
- `#1328` (the Cloudflare human task) exists on main.

## Could not verify (environment)
- Post-deploy `check-deployed` and the crawler-IP fetches are not run.
- The Cloudflare dashboard was not reachable from here.

## Suggestions
- Prerender `/for-clients` through the same path as `/`, then add it back to the sitemap and to `check-deployed`.
- Fix the probe by merging headers, and add a `/for-clients` probe.

## Verdict
`needs some work` — `/for-clients` is a JS-only shell linked from `index.md`, and `check-deployed` drops the crawler UA on the Markdown probe.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-09T19:44:35.768Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

