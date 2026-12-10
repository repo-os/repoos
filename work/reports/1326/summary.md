---
id: summary
title: summary
type: feature
status: inbox
priority: p2
area: general
assigned_to: ai
created_by: ""
branch: ""
---
## TL;DR

The marketing landing page was shipping a client-only Vite shell. Without JavaScript, crawlers got a partial generated fallback built from `llms.txt`, not the real page or the “Built with RepoOS” catalogue; `Accept: text/markdown` on `/` also returned the short overview. The docs site, built with VitePress, prerendered fully, which explains the asymmetry. The branch now prerenders the actual Vue landing page at build time, derives `/index.md` from that same render, and serves the agent text files with explicit content types. It merged as `97397a378286249d0a8db887ba048f0303a754eb`. The final review verdict was **good to go** (pass 6), but live post-deploy verification and Cloudflare evidence remained human-gated under #1328.

## Outcome

The root cause was established by testing production, not assumed: `GET /` returned a thin `data-agent-fallback` HTML shell containing installation text and a starter prompt, while the real Vue application — including all six “Built with RepoOS” cards — existed only after the module script ran. The Worker’s Markdown negotiation for `/` selected the shortened `llms.txt` overview rather than page content. The docs deployment behaved differently because VitePress emits complete static HTML. Both sites sit behind the same Cloudflare account, so the docs/landing asymmetry pointed at build output and Worker routing, not blanket bot blocking.

What shipped:

- Build-time SSR of the real Vue landing page into `index.html`, for `/` and `/for-clients`, using `vue/server-renderer` via `vite-plugin-prerender.ts`.
- `dist/index.md`, generated from that rendered HTML by `ssr-markdown.ts`, so the human page and the Markdown representation cannot drift.
- Worker routing for `/index.md`, `llms.txt`, `robots.txt` and `sitemap.xml` with explicit UTF-8 content types, Markdown negotiation on `/`, `Vary: Accept`, and the required `run_worker_first` entries.
- A canonical project catalogue in `shared/projects.ts`; the implementation kept the six live entries, including WifiPic, even though the task body still said five.
- Build-time assertions that the rendered HTML contains the full catalogue, that agent files exist with the right shape, and that the old fallback stub is absent, plus tests for the Markdown serializer and Worker routes.
- `landing/check-deployed.ts`, a post-deploy probe for status codes, content types, redirects, catalogue presence, docs links and release data, under browser and crawler user agents.
- The incident write-up in `docs/landing-crawler-investigation-1326.md`, and `user-docs/built-with-repoos.md` for the shared catalogue.

The normal browser experience was intended to be unchanged: the same Vue components render, and the client still mounts over the prerendered markup. Review captures showed the hero and all six project cards with a clean console. The client uses `mount()` rather than `hydrate()`, so prerendered markup is replaced on load; theme or entrance flicker was not browser-verified.

Two acceptance areas are not claimed as complete. The ChatGPT-specific failure to retrieve `llms.txt` and `robots.txt` was not reproduced from this environment, and Cloudflare AI Crawl Control, managed robots, WAF and bot protection were not checked with account access. That human step is #1328. No post-deploy `check-deployed` run is recorded in the supplied facts, so live production acceptance of the new routes is not evidenced here, even though the close-out pipeline reported `release:success`.

## Process stats

- **Engineering rounds:** 4 recorded round reports.
- **Review passes:** 6 — passes 1–5 “needs some work”, pass 6 “good to go”.
- **Wall clock, created to done:** 22h 20m 17s, from 2026-12-09T17:51:35Z to 2026-12-10T16:11:52Z.
- **Close-out gate:** completed in 2,876s.
- **Engineers:** round 1 on codex / `gpt-6.1-terra`; rounds 2–4 on cursor / `composer-2.5`. Engineer overrides were recorded at 2026-12-09T20:09:01Z and 2026-12-09T20:54:22Z. The two engineer session records both start at 2026-12-09T18:32:37.500Z:
- `gpt-6.1-terra`: 3,319s, 18,617,553 tokens, cost not recorded, ended errored.
- `composer-2.5`: 18,817s, 3,000 tokens, cost not recorded, finished with a Cursor finalization error.
- **Reviewers:** six sessions, all claude code / `haiku`. Elapsed times 111s, 90s, 88s, 128s, 110s, 90s; tokens 22,468 + 17,967 + 17,694 + 24,340 + 22,196 + 18,980 = 123,645; recorded cost total $0.19972289.
- **Debuggers:** six sessions on opencode-go / `deepseek-v4.1-flash`, each 3–9s; tokens and cost not recorded.
- **PM:** one session on opencode-go / `deepseek-v4.1-flash`, 87s, 23,234 tokens, $0.
- **Routing:** one Model router (jev) session, model unknown, 0s.
- **Restarts/swaps:** four watchdog restarts after 10 minutes with no live process, six debugger sessions, and the engineer model swap from codex to cursor.

## What went wrong

- **Codex crash loop.** The `gpt-6.1-terra` engineer turn crashed repeatedly with `Reading additional input from stdin... Open Raw CLI error`. After the first handoff finalization was interrupted by a server reload at 19:42:37Z, the watchdog restarted the engineer at 20:19:50Z, 20:30:06Z, 20:40:21Z and 20:50:37Z; each restart ended with the same CLI error. Six debugger sessions ran. The loop was broken by the engineer override at 20:54:22Z, after which `composer-2.5` carried rounds 2–4.
- **Turns that ended without a handoff.** Two early engineer turns exited with code 0 and no review request (18:34:45Z, 19:33:04Z); the watchdog auto-surfaced the task at 19:38:27Z. Many later turns were ended deliberately with exit code 143 to deliver queued messages that had waited about three minutes. The work survived on the branch, but delivery and handoff were repeatedly delayed.
- **Handoff gate failures.** The gate failed at least eight distinct times: `agent-file-build-checks.test.ts` (21:22:28Z, repeated 09:35:22Z), a server-side finalization timeout (22:00:35Z, repeated 15:23:28Z), “nothing to commit” while finalizing the engineering report (00:28:54Z), `landing-clients.test.ts` failures because Vitest lacked the `__REPOOS_PRERENDER_FOR_CLIENTS__` define (01:06:55Z), the unrelated `work-board-large-perf-browser.test.ts` WebKit budget test (01:36:04Z, repeated 02:11:39Z), a Vite build failure (03:08:29Z), a worktree change during the gate (`landing-llms-cache.test.ts` appeared, 09:59:05Z), and a missing `.repoos/engineering-report-drafts/1326.md` (14:40:47Z). Each was fixed on the branch or by letting the gate finish; the two finalization timeouts and the perf-browser failures were environmental rather than landing defects.
- **Resource pressure.** At 03:38:39Z the watchdog escalated a check wait: swap in/out 3.1 MB/s over 29.246s against a 1.0 MB/s limit, already 30 minutes into the handoff deadline. It stayed escalated to 3h 01m, triggered `needs_input`, and cleared at 06:23:00Z. One gate was SIGTERM’d at 19/838 tests under pressure. A later nudge held work because CPU idle was 3% (below 5%). Numerous orphaned `sleep 60`, `git bundle`, `check --fix` and `ssh` processes were stopped by the harness. The final close-out gate did complete, in 2,876s.
- **Review found real delivery bugs, not just style.** Pass 1 found broken Markdown headings and whitespace, an unfenced install command, run-together navigation, missing build assertions for `index.md`/`robots.txt`/`sitemap.xml`, and no Cloudflare handoff. Pass 2 found `/for-clients` advertised in the sitemap while still an empty shell, Markdown text glued together, and prerender depending on `process.cwd()`. Pass 3 found the empty `/for-clients` still linked from `index.md` and a header-spread bug that dropped the crawler user agent from the `Accept: text/markdown` probe. Pass 4 found inline text trimmed at element boundaries — `Built withRepoOS`, `RepoOS.The` — with tests locking in the defect, plus missing `run_worker_first` registration. Pass 5 found a `/for-clients` redirect loop: the Worker rewrote to `/for-clients/index.html`, which the ASSETS binding redirected with a trailing slash, while `/for-clients` itself returned a 307. Pass 6 confirmed the loop was fixed and no code defect remained.
- **Review and environment gaps.** The task body’s “five approved entries” was stale: the live page had six, with WifiPic approved in #1316. The implementation preserved six, and the investigation doc recorded the decision, but the spec was not updated. The no-JavaScript production check and the Cloudflare settings check could not be completed from the agent environment; #1328 was filed rather than faking either.

## Learnings

- **The docs/landing asymmetry was the useful signal.** Same Cloudflare account, different build output: VitePress prerendered, Vite shipped an empty `#app`. “Symmetric responses across user agents but asymmetric page completeness” usually means “what is in the HTML without JavaScript”, not bot blocking. This belongs in `docs/agent-debugging-and-incidents.md`, with the incident detail already in `docs/landing-crawler-investigation-1326.md`.
- **A crawler user-agent string is not a crawler.** Production curls from this environment could not reproduce ChatGPT’s retrieval failure or establish the network/reputation context. Keep production-response evidence separate from account-level security evidence, and do not treat a successful GPTBot request as proof that OpenAI’s fetcher can retrieve the page.
- **Worker routes only run when `run_worker_first` lists them.** Unit tests that call the handler directly pass while production never reaches the branch. `landing-llms-cache.test.ts` now asserts the registration for `/index.html` and `/for-clients`; this checklist should be written into the landing deployment docs.
- **Worker-to-ASSETS routing has now produced three incidents** (the `/for-clients` rewrite loop, the `/index.html` 307, and the earlier unregistered branch). This is a durable hazard worth a short `docs/` note or ADR: do not rewrite to a path that the ASSETS binding will redirect, and probe the live Worker rather than only the handler.
- **HTML and Markdown must come from one render.** Prefer walking the rendered tree with explicit inline/block handling over global regex cleanup. Assert known-bad strings are absent (`Built withRepoOS`, `RepoOS.The`) instead of snapshotting whatever the serializer currently emits. Any URL linked from `index.md` must be prerendered or omitted; a sitemap entry is a promise of crawler-ready content.
- **Operational lessons from the long gate:** the full suite can exceed the handoff deadline under memory pressure, and orphaned processes survive turn endings. The pattern belongs in `docs/debugging-check-failures.md` and the handoff guidance in `docs/agent-workflow-rules.md`, not just in this report.
- **Stale specs cause review churn.** When the live source and the task body disagree on canonical content, fix the spec or record the decision in the task and `docs/`. The six-versus-five catalogue question consumed review attention that belonged to the delivery bug.

## Follow-ups

- **#1328** (dependent, inbox, created 2026-12-09T23:37:50Z) — “Human: inspect Cloudflare crawler settings for repoos.org (#1326)”. Reason: agents lacked authorized access to AI Crawl Control, managed robots, WAF, bot protection and cache rules, and the ChatGPT-specific `llms.txt`/`robots.txt` retrieval failure was not reproduced locally.
- No other tasks are linked to #1326. Review pass 6 left non-blocking suggestions unfiled: remove the dead `/index.html` Worker branch, strip the `?appearance=dark` query from agent-facing links, and add a `/for-clients/` probe to `check-deployed.ts`.

<!-- repoos:generated-changes -->
## Changed files

- M landing/worker.ts: +2 / −1
- M src/ui-app/tests/landing-enquiry.test.ts: +1 / −1
