---
id: "1321"
title: Make Built with RepoOS projects discoverable to AI agents
type: feature
status: done
priority: p2
area: [landing, docs]
merged_commit: 35efecfce1c8e2ef46bbe95266f2102f4502544d
assigned_to: ai
created_by: hello@repoos.org
branch: feat/make-built-with-repoos-projects-discover
cli_override: codex
model_override: gpt-6.1-terra
created_at: "2026-12-09T12:29:24Z"
updated_at: "2026-12-09T18:43:29Z"
last_close_out_gate_ms: 1205437
last_close_out_gate_at: "2026-12-09T18:41:01.674Z"
review_passes: 1
---
## Problem

An AI agent (Muse) was asked about Nick's RepoOS projects. It fetched repoos.org as text/llms.txt-style content, got a good summary of RepoOS itself, and completely missed the "BUILT WITH REPOOS — A few things we've built" section on the live homepage. It then incorrectly concluded the site does not list the portfolio, and a human had to screenshot the section to correct it.

That is a discoverability bug. Agents are a primary audience for RepoOS, and real shipped projects — and their diversity — are some of our strongest proof. Today that proof exists only where a human scrolling a JavaScript-rendered homepage would see it:

- `https://repoos.org/` is a Vue SPA: the static `index.html` ships an empty `<div id="app">`, so a plain text fetch contains none of the six projects.
- `https://repoos.org/llms.txt` (`renderLlmsTxt()` in `landing/vite-plugin-llms-txt.ts`) describes RepoOS, install, and docs, but never names a single shipped project.
- The docs site index (`https://docs.repoos.org/llms.txt`, generated from `user-docs/`) has no page about the projects.
- The GitHub README never names them either.

The six projects currently shown on the homepage, which must be represented accurately and nowhere else invented:

| Project | Description | Platform / type | URL |
| --- | --- | --- | --- |
| DivotBar | An open-source Mac status bar designed around the camera notch. | macOS, open source | https://divotbar.app |
| Tiao | An Android app for frequent travellers: currencies, time zones, sunrise and local info when you land. | Android, travel utility | https://tiao.jachowski.fyi |
| Neung | One person, one button: a tiny, private Android app for calling the person you call most. | Android, personal utility | https://neung.jachowski.fyi |
| Laisen | A Thai-first Android app for preparing, signing and tracking business documents. | Android, Thai-first business software | https://laisen.jachowski.fyi |
| JaiNotes | A native, local-first notes app that works offline. | native, local-first / offline | https://jainotes.jachowski.fyi |
| WifiPic | An Android app: photograph a Wi-Fi sign, check the details, and connect. | Android, utility | https://wifipic.jachowski.fyi |

## Desired UX

An agent that fetches only `https://repoos.org`, only `https://repoos.org/llms.txt`, or only the docs site should be able to list all six projects correctly, with their one-line descriptions and URLs. A human should still see exactly the same homepage as today.

Concretely, the "Built with RepoOS" section becomes a first-class, machine-readable fact about RepoOS:

- `repoos.org/llms.txt` has a short "Built with RepoOS" section near the top (not buried after install/docs), one line per project with name, description, platform/type and URL.
- A plain, no-JavaScript fetch of `repoos.org` returns the same six projects in real HTML: semantic headings and real `<a href>` links, not an empty app shell.
- `docs.repoos.org` has a page listing the projects, reachable from the docs index/nav and present in `docs.repoos.org/llms.txt` and `llms-full.txt`.
- The GitHub README names the six projects with links.
- Structured data (JSON-LD `ItemList` / `SoftwareApplication`) and meta description / Open Graph reflect the projects where it is sensible, without turning the site into marketing copy.
- The diversity is stated where it helps (macOS and Android; open source and native apps; consumer utilities and Thai-first business software; local-first/offline and travel tools).

## Acceptance criteria

- [ ] A plain text fetch of `https://repoos.org` (no JavaScript) contains all six project names, their descriptions, and their URLs — verified with `curl -sL https://repoos.org` plus a grep for each name and URL.
- [ ] Fetching `https://repoos.org/llms.txt` alone is enough for an agent to list all six projects correctly (name, one-line description, platform/type, URL).
- [ ] The docs site — a page under `docs.repoos.org` plus its `llms.txt` / `llms-full.txt` — mentions the projects and links to them, and the docs index links to that page.
- [ ] No mention of Kamrai or any unreleased project anywhere: `grep -ri kamrai` across the touched sources and the fetched pages returns nothing.
- [ ] The homepage still looks the same; the only visible change is none (the cards render as they do today, from the same data).
- [ ] There is one source of truth for the project list, and a test or build assertion fails if the homepage, `llms.txt`, docs listing or README drift apart (or, if that is genuinely too invasive, each copy carries a comment/checklist pointing at the others and the report explains why).
- [ ] `sitemap.xml` / `robots.txt` are checked: any new discoverable page is in the sitemap (landing `landing/public/sitemap.xml`; docs sitemap is generated), and nothing new is accidentally disallowed.
- [ ] Structured data is valid JSON-LD (parse it in a test or with `python -m json.tool`) and names only the six released projects.
- [ ] Final report includes the diff summary and the exact URLs verified, plus which checks were run.

## Notes for AI

**Existing structure (do not re-invent):**

- Homepage project data already lives in `landing/src/App.vue` as `const builtProjects` (`name`, `description`, `url`, `icon` for the six cards). Icons live in `landing/public/projects/`. Cards render in the `#built-with-repoos` section.
- `landing/vite-plugin-llms-txt.ts` builds `renderLlmsTxt()`, emits `dist/llms.txt`, and already runs a self-check during `cd landing && bun run build` (`landing agent-file check passed …`). Extend that check rather than adding a parallel one.
- The landing worker (`landing/worker.ts`) serves `/llms.txt` and redirects `/llms-full.txt` to `https://docs.repoos.org/llms-full.txt`; keep that redirect.
- The docs site is a separate VitePress project in `user-docs/`. `user-docs/.vitepress/llms-index.ts` auto-discovers every `.md` page into `llms.txt` / `llms-full.txt`; `user-docs/scripts/check-llms.ts` fails the docs build if a page is missing from them. A new page **must** also be added to the sidebar/nav in `user-docs/.vitepress/config.mts` (the comment there says a new page not added there won't appear in navigation).
- `landing/` and `user-docs/` are standalone deploy projects (own lockfiles, own node_modules), but they already import repo-root modules (`../shared/release.js`, `../agent/install-commands.js`), so a repo-root shared module is the established pattern.
- Landing tests that will notice this work: `src/ui-app/tests/landing-llms-txt.test.ts` and `src/ui-app/tests/agent-file-build-checks.test.ts`.

**Single source of truth (preferred):**

- Add one repo-root data module, e.g. `shared/projects.ts` (or `projects.json` if that fits the existing `shared/` conventions better), exporting the six projects with `name`, `description`, `url`, `icon`, and a derived `platform`/`type` label. Keep the descriptions verbatim from the table above.
- Feed it to: `landing/src/App.vue` (`builtProjects`), `renderLlmsTxt()` in the landing plugin, the docs page, and (if importable) the README generation.
- The README is the hard one — Markdown can't import a TS module. Do not hand-maintain it silently: either generate the README section with a small script/test, or add a repo test asserting the README contains each `name` + `url` from the shared data. Pick whichever is smaller; state which in the report.
- If cross-project imports prove invasive (VitePress root restrictions, landing's "standalone" build), fall back to one generated JSON file committed at the repo root and consumed by all three, still with a drift test. Do not leave three hand-edited lists with no guard.

**Static HTML / prerendering (acceptance #1):**

- `landing/index.html` currently has `<div id="app"></div>` and the Vue app is client-side, so `curl https://repoos.org` has no projects. Make the section real static HTML at build time. Preferred: prerender the homepage (or at least the section) into `dist/index.html` during `vite build` and hydrate it, sourced from the shared project data. Acceptable, simpler fallback: emit a semantic `<section aria-labelledby>` / `<noscript>` block listing the six projects with `<h2>`, `<h3>`, and `<a href>` into `dist/index.html`, and make sure Vue mounting does not leave duplicated cards.
- Whichever approach you take: no duplicate cards in the DOM after hydration, no visual redesign, and the text must come from the shared data (not a hand-copied second list).
- Keep real URLs as `href`s (`divotbar.app`, `*.jachowski.fyi`), not JS click handlers.

**llms.txt content rules:**

- Put the section near the top — after the one-paragraph RepoOS summary and before "How it works" — titled `## Built with RepoOS`.
- One line per project, e.g. `- [Tiao](https://tiao.jachowski.fyi) — An Android app for frequent travellers: … (Android travel app)`. Include a single sentence on the diversity (macOS + Android, open source + native, consumer + Thai-first business, local-first/offline + travel).
- No invented claims, user counts, testimonials, pricing, or "thousands of users". Only the six above. Do not mention Kamrai or any unreleased/private project.
- Keep it short: this is a pointer section, not a landing page.

**Docs page:**

- Add `user-docs/built-with-repoos.md` (route `/built-with-repoos`), linked from `user-docs/index.md` and the sidebar in `user-docs/.vitepress/config.mts`. Give it a clear title and a first line usable as the llms index description.
- Do not change the docs build gating; `bun run build` in `user-docs/` runs `check-llms`, `check-ai-agents`, `check-links` — make sure all three pass.

**Structured data / meta / sitemap:**

- Add JSON-LD `ItemList` of `SoftwareApplication` entries (name, description, url, applicationCategory/platform where honest) in the landing HTML (static or prerendered). Do not invent ratings, offers, or aggregate counts.
- Only extend the meta description / Open Graph if it stays honest and short; the primary description should still describe RepoOS, not become a project list.
- `landing/public/sitemap.xml` currently lists only `/`; add any new landing route if you create one (prefer not to — put the projects page on the docs site instead). The docs sitemap is generated; confirm the new page appears.
- `robots.txt` already allows all and points at the sitemap; only touch it if a new page needs it.

**Assumptions:**

- The docs page is the docs-side home for the portfolio; no new landing route is added.
- "Platform/type" labels in `llms.txt` are short factual descriptors derived from the descriptions above (e.g. "macOS open-source", "Android travel app"). JaiNotes' platform is not stated in the brief — describe it as "native, local-first" without naming iOS/Android.
- Deployed-site acceptance checks can only be re-run after the landing and docs deploys; if you verify locally (built `dist/`), say so explicitly and list the local URLs/files checked as well as the production URLs.

**Do not:**

- Do not add Kamrai or any unreleased project, anywhere.
- Do not redesign the homepage, reorder sections, or change the card visuals.
- Do not hand-write `work/*.md` or edit another task's files.
- Do not run `repoos serve`; use the normal build/test commands (`cd landing && bun run build`, `cd user-docs && bun run build`, `bun run test`, `repoos check --changed main`).
- Do not touch `repoos.toml`.
- If you change the rendered homepage markup, declare a `## Shots` entry for `/` (the `#built-with-repoos` section) so review can see it; visual parity is the point.

**Verification commands to report:**

```
curl -sL https://repoos.org | grep -E "DivotBar|Tiao|Neung|Laisen|JaiNotes|WifiPic"
curl -sL https://repoos.org/llms.txt
curl -sL https://docs.repoos.org/llms.txt | grep -i "built with"
curl -sL https://docs.repoos.org/built-with-repoos.md
curl -sL https://docs.repoos.org/llms-full.txt | grep -E "DivotBar|WifiPic"
grep -ri kamrai landing user-docs README.md shared 2>/dev/null
```

## Scope

In scope: one shared project list and drift guard; homepage static/prerendered project section; landing `llms.txt` section; docs page plus docs `llms.txt` / `llms-full.txt` coverage and nav/index link; GitHub README section; JSON-LD and meta/OG where sensible; sitemap/robots check.

Deferred: visual redesign, screenshots or testimonials for projects, adding project #7 or any unreleased work, new landing routes, broader marketing copy, and any change to RepoOS product behavior.

## Related

- #1311 — Landing page: Built with RepoOS section (added the five-card section)
- #1316 — Landing page: add a WifiPic card (brought it to six and set the final URLs)
- `docs/agent-ui-and-preview-conventions.md` — static-rendering and shot conventions for landing changes
- `landing/src/App.vue`, `landing/vite-plugin-llms-txt.ts`, `landing/worker.ts`, `user-docs/.vitepress/llms-index.ts`, `user-docs/.vitepress/config.mts`

## Shots
```json
[
{
"label": "Built with RepoOS project listing",
"target": "Docs site",
"route": "/built-with-repoos",
"highlight": ".vp-doc h1"
}
]
```

## Original prompt

Task: Make the "Built with RepoOS" projects discoverable to AI agents, not just humans scrolling the homepage.

What happened: An AI agent (Muse) was asked about my RepoOS projects. It fetched repoos.org as text / llms.txt-style content, got a good summary of RepoOS itself, but completely missed the "BUILT WITH REPOOS — A few things we've built" section on the live homepage. It then incorrectly concluded the site doesn't list my portfolio. A human had to screenshot the section to correct it. That's a discoverability bug: agents are a primary audience for RepoOS, and real shipped projects — and their diversity — are some of our best proof.

The six projects currently on the homepage, which must be represented accurately:
1. DivotBar — An open-source Mac status bar designed around the camera notch. — https://divotbar.app
2. Tiao — An Android app for frequent travellers: currencies, time zones, sunrise and local info when you land. — https://tiao.jachowski.fyi
3. Neung — One person, one button: a tiny, private Android app for calling the person you call most. — https://neung.jachowski.fyi
4. Laisen — A Thai-first Android app for preparing, signing and tracking business documents. — https://laisen.jachowski.fyi
5. JaiNotes — A native, local-first notes app that works offline. — https://jainotes.jachowski.fyi
6. WifiPic — An Android app: photograph a Wi-Fi sign, check the details, and connect. — https://wifipic.jachowski.fyi

Note the diversity, and say so explicitly where it helps: macOS and Android, open-source and native apps, consumer utilities and Thai-first business software, local-first/offline and travel tools. Do NOT add Kamrai or any other unreleased project — only these six.

Please audit and update everywhere an AI agent would plausibly look, including as applicable:
- https://repoos.org/llms.txt — add a clear "Built with RepoOS" section near the top, not buried: one line per project with name, description, platform/type, and URL.
- Any llms-full.txt or equivalent concatenated-docs file.
- The docs site (docs.repoos.org) and its llms.txt / index — at minimum a page or section listing the projects, linked from the docs index, so an agent reading only the docs still finds them.
- The GitHub repo README.
- Homepage HTML itself: make sure the project cards are present in the server-rendered / static HTML text (not only rendered client-side), with semantic headings and real links, so a plain text fetch of repoos.org includes them.
- Structured data (JSON-LD ItemList / SoftwareApplication) and meta description / Open Graph, if we have them — include the projects where sensible.
- sitemap.xml / robots.txt if relevant to discovery of any new page.

Implementation guidance:
- Prefer a single source of truth for the project list (e.g. one data file) that generates the homepage cards, llms.txt section, and docs listing, so they can't drift apart when I add project #7. If that's too invasive, explain why and at least leave a comment/checklist in each place pointing at the others.
- Keep llms.txt concise — this is a short section, not marketing copy. No invented claims, user counts, or testimonials.
- Don't change the visual design of the homepage beyond what's needed for semantic/static rendering.

Acceptance criteria — verify and report each one:
1. A plain text fetch of https://repoos.org (no JavaScript) contains all six project names, descriptions, and URLs.
2. Fetching https://repoos.org/llms.txt alone is enough for an agent to list all six projects correctly.
3. The docs site / its llms.txt mentions the projects and links to them.
4. No mention of Kamrai or any unreleased project anywhere.
5. Show me the diff summary and the exact URLs you verified.

## Activity

- 2026-12-09T12:29:24Z · created · hello@repoos.org
- 2026-12-09T12:31:31Z · status draft→inbox, title, area, body: Problem (added); Desired UX (added); Acceptance criteria (added); Notes for AI (added); Scope (added); Related (added)
- 2026-12-09T17:02:00Z · cli_override, model_override
- 2026-12-09T17:02:08Z · status inbox→ready
- 2026-12-09T17:02:13Z · status ready→active, branch
- 2026-12-09T17:07:39Z · body
- 2026-12-09T17:11:40Z · body
- 2026-12-09T17:21:13Z · body
- 2026-12-09T17:27:18Z · CTO nudge: held — handoff gate is running
- 2026-12-09T17:31:44Z · note: ui verification passed: 1 of 1 shot captured with clean console
- 2026-12-09T17:31:48Z · status active→review
- 2026-12-09T17:31:48Z · message_queued at 2026-12-09T17:31:48.959Z
- 2026-12-09T17:33:07Z · note: review pass 1: good to go
- 2026-12-09T18:32:12Z · message_overdue: still queued after 60m without being delivered
- 2026-12-09T18:41:01Z · close-out gate completed in 1205s
- 2026-12-09T18:41:19Z · message_dropped: 1 queued message(s) discarded — task is done
- 2026-12-09T18:43:29Z · status done→done, release:success
