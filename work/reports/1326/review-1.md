---
task: "1326"
pass: 1
at: "2026-12-09T19:46:39.380Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/landing-page-must-be-readable-without-ja
state: ok
tree_identity: "dc7d2e8dc:41286adfff"
---
## Verdict
`needs some work` — the no-JavaScript HTML is fixed, but the Markdown output has broken headings, the build check misses the agent files, and the Cloudflare handoff is missing.

## Relevance
`needs rescoping` — the premise holds, but the spec's "five approved entries" is stale: the page now has six, with WifiPic approved separately in #1316.

## Evidence
None

## Bugs
- **Class: markdown whitespace serialization** — `landing/vite-plugin-prerender.ts` `toMarkdown`/`visit` keeps raw template whitespace. `landing/dist/index.md` lines 8–9 read `# The repo is the` / ` operating system.`, so the H1 breaks. Paragraphs start with a stray space. The install command is split into a bare `$` line and an unfenced `curl` line. Nav links run together (`[The problem](#why)[How it works](#how)…`). Every `h1`–`h6`, `p`, `li`, `a` and `pre`/`code` path in `visit` has the same problem.
- **Class: unmet build-time assertion** — `landing/vite-plugin-prerender.ts` `closeBundle` checks only the HTML catalogue and the absence of `data-agent-fallback`. Nothing asserts that `dist/index.md`, `robots.txt` or `sitemap.xml` exist or carry their content types. Those types are tested only against the Worker in `src/ui-app/tests/landing-llms-cache.test.ts`. The same gap applies to `landing/vite-plugin-llms-txt.ts` `closeBundle`, which checks only `llms.txt`.
- **Class: unmet human handoff** — `docs/landing-crawler-investigation-1326.md` ("Findings", last paragraph) says "No dashboard value or change is asserted here." It gives no dashboard location or value and files no needs-input task. AI Crawl Control, managed robots, WAF, bot protection and cache rules are all unaddressed.

No further findings of this class were found after grepping: `landing/vite-plugin-prerender.ts`, `landing/vite-plugin-llms-txt.ts`, `landing/worker.ts`, `landing/check-deployed.ts`, `landing/README.md`, `landing/package.json`, `docs/landing-crawler-investigation-1326.md`, `src/ui-app/tests/landing-llms-cache.test.ts`, `landing/dist/`.

## Edge cases
- Root cause is only partly established. The no-JS fallback defect is shown in production. The ChatGPT retrieval failure is not reproduced; the investigation says so. Production was not redeployed, so the post-deploy probe has not run.
- `/` HTML has no `Vary: Accept` (the only `Vary` is on the Markdown branch in `worker.ts`), while production `/` shows `cf-cache-status: HIT`. A cached HTML response could answer a Markdown-preferring request.
- `/for-clients` is now in `sitemap.xml`, but `landing/for-clients/index.html` is still the empty `#app` shell.
- No bare `node`, `npm` or `npx` invocations in the diff; `node:fs` imports are module specifiers only.
- Handoff captures (tree 41286adff; reviewed HEAD differs only in bookkeeping) show the hero rendering normally at 390 and 1280 widths, with no blank or error state. The "Built with RepoOS" cards are below the fold and not captured.
- The landing checklist reports only a task-file merge WARN, with no source conflicts. I did not re-run the merge check.

## Could not verify (environment)
- Cloudflare dashboard, AI Crawl Control and security events: no authorized access.
- Requests from OpenAI's fetcher IPs or other regions.
- Live post-change behavior of `/index.md`, `/robots.txt`, `/sitemap.xml` and no-JS `/`; `bun run check-deployed` must run after deploy.

## Suggestions
- Collapse whitespace in text nodes, fence the install command, and add a build assertion covering `dist/index.md`, `robots.txt`, `sitemap.xml` and their content types.
- Add `Vary: Accept` to the `/` HTML response.
- Update the spec's "five" to six, and note that `/for-clients` is a JS-only shell listed in the sitemap.

## Verdict
`needs some work` — Markdown headings and whitespace are broken, the build check misses agent files and content types, and the Cloudflare human handoff is missing.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-09T19:44:35.768Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

