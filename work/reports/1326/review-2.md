---
task: "1326"
pass: 2
at: "2026-12-09T23:19:49.749Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/landing-page-must-be-readable-without-ja
state: ok
tree_identity: "fefe08d84:41286adfff"
---
## Verdict
`needs some work` — the no-JS HTML and the Markdown route are in place, but `/for-clients` is now a JS-only sitemap entry, Markdown text still runs together, and the Cloudflare human handoff is unfiled.

## Relevance
`still relevant` — the no-JavaScript fallback was a real defect and the Markdown and robots/sitemap routes are still needed.

## Evidence
- `docs/landing-crawler-investigation-1326.md` has production curl output for `/`, `/robots.txt`, `/sitemap.xml`, `/index.md` and docs, for both user agents. The ChatGPT retrieval failure is not reproduced, and the doc says so.
- Handoff captures (`/` at 390×844 and 1280×800) are STALE for `41286adff`, not `fefe08d84`. Re-capture on the final tree. The "Built with RepoOS" cards are not in either capture.

## Bugs
- **Class: JS-only shell exposed to crawlers** — `landing/public/sitemap.xml` now lists `/for-clients`, but `landing/for-clients/index.html` is an empty `<div id="app"></div>`. `vite-plugin-prerender.ts` only transforms `landing/index.html`, `worker.ts` routes `/for-clients` to that shell, `dist/index.md` links to it, and `check-deployed.ts` never probes it.
- **Class: markdown whitespace serialization (still open from pass 1)** — `landing/ssr-markdown.ts` `visit` concatenates sibling boxes with no separator. `dist/index.md` reads `tasks completed550+built with RepoOS100%current versionv0.5.99released Dec 7, 2026`, `[Download for Mac →](…)[Read the guide →](…)`, `merge.RepoOS puts`, and `We build RepoOS with RepoOS.The board`. Block children of `<li>` are flattened by `collapseInlineText`, so the four How-it-works steps render as `- 01 ### Write the task …` with a literal `###`. The new `landing-ssr-markdown.test.ts` covers only four shapes.
- **Class: unmet human handoff (Cloudflare)** — the investigation doc's table (around lines 351–357) lists dashboard paths and "what to check" for AI Crawl Control, managed robots, WAF, bot protection and cache rules. It records no ruled-in or ruled-out result, no exact value, and no needs-input task. This is the criterion the pass-1 review flagged, and it is still open.
- **Class: cwd-dependent nested build** — `landing/vite-plugin-prerender.ts` `buildStart` calls `createServer({ configFile: false })` without `root`, so `ssrLoadModule("/src/App.vue")` resolves against `process.cwd()`. It works under `repoos.toml` (`cwd = "landing"`) but would break if the build ran from the repo root. Not run here.

No further findings of this class were found after grepping: `landing/public/sitemap.xml`, `landing/worker.ts`, `landing/check-deployed.ts`, `landing/vite-plugin-prerender.ts`, `landing/for-clients/`, `landing/dist/index.md`, `landing/dist/llms.txt`, `landing/ssr-markdown.ts`, `docs/landing-crawler-investigation-1326.md`.

## Edge cases
- Pass-1 items checked: `Vary: Accept` on `/` HTML is fixed; the build-time check now covers `dist/index.md`, `robots.txt` and `sitemap.xml`; the H1 and fenced install command are fixed.
- Markdown links are relative fragments (`#why`, `#how`, `#top`) and `/for-clients?appearance=dark`. These do not resolve for an agent reading `index.md` on its own.
- `worker.ts` `/index.html` branch is unreachable in production, since `/index.html` is not in `run_worker_first`.
- `check-deployed.ts` checks one docs link and never sends `Accept: text/markdown` to `/`.

## Could not verify (environment)
- Cloudflare dashboard, AI Crawl Control, security events: no authorized access.
- Post-deploy `bun run check-deployed` and a crawler-IP fetch: not run.
- Cross-OS build from the repo root: not run.

## Suggestions
- Prerender `/for-clients` too, or drop it from `sitemap.xml` until it is.
- Use absolute URLs in `index.md` links.
- Add `Accept: text/markdown` and docs-link probes to `check-deployed.ts`.

## Verdict
`needs some work` — the `/for-clients` JS-only sitemap entry, run-together Markdown text, unfiled Cloudflare handoff and cwd-dependent prerender need fixing first.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-09T19:44:35.768Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

