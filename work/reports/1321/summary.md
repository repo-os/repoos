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

The six released Built with RepoOS projects are now discoverable to text-only AI agents. They appear in the landing page's static no-JS HTML, in `repoos.org/llms.txt`, on a new docs page with full `llms.txt` / `llms-full.txt` coverage, and in the README — all fed from one shared project module with a build-time drift guard. The visible homepage is unchanged. One review pass returned `good to go` with no bugs; the task landed as `35efecfce1c8e2ef46bbe95266f2102f4502544d`.

## Outcome

The original bug: Muse fetched repoos.org as text, found only the RepoOS summary, and concluded the portfolio didn't exist. The project cards lived solely inside a client-rendered Vue SPA.

What shipped:

- **`shared/projects.ts`** — one repo-root module holding the six projects (`name`, `description`, `url`, `icon`) plus factual platform/type labels, descriptions kept verbatim from the brief. This is the single source of truth.
- **`landing/src/App.vue`** — `builtProjects` now imports from the shared module instead of owning a duplicated list. The card template is untouched, so the homepage renders exactly as before.
- **`landing/vite-plugin-llms-txt.ts`** — `renderLlmsTxt()` gained a concise `## Built with RepoOS` section placed near the top, after the RepoOS summary and before "How it works": one line per project with name, description, platform/type and URL, plus a single sentence describing the range (macOS and Android, open source and native, consumer utilities and Thai-first business software, local-first/offline and travel tools). The plugin's existing agent-file self-check was extended rather than duplicated — it now compares the marked lists against the shared data, including descriptions, labels, links, ordering and additions.
- **Static HTML** — the existing build-time agent fallback was extended instead of introducing full server-side rendering: the emitted HTML now carries semantic project headings and real `<a href>` links (not click handlers), and Vue replaces that content on mount. The head also carries JSON-LD `ItemList` of `SoftwareApplication` entries covering the six projects and nothing invented (no ratings, offers or counts). Meta descriptions mention native apps and utilities while still describing RepoOS rather than becoming a project list.
- **Docs** — new `user-docs/built-with-repoos.md`, linked from `user-docs/index.md` and the sidebar in `user-docs/.vitepress/config.mts`. The existing auto-discovery put it into `llms.txt`, raw Markdown and `llms-full.txt`; the docs sitemap includes it. No new landing route was added, so `landing/public/sitemap.xml` needed no change.
- **README** — a section naming all six projects with links. Because Markdown cannot import a TypeScript module, this copy is checked-in text guarded by the build check rather than silently hand-maintained; that choice, and the reasons for the Markdown copy, were stated in the engineering report.

Final verdict: review pass 1, `good to go`, `still relevant`, no code defects found. The reviewer grepped the touched surfaces, the branch diff for bare `node`/`npm`/`npx`, and confirmed the homepage template change was a data import only. The reviewer flagged that production `curl` acceptance could not be run pre-deploy; local built artifacts were verified instead (details below).

## Process stats

- **Dev rounds:** 1 (single engineering round, no restarts).
- **Review rounds:** 1 pass, verdict `good to go` (2026-12-09T17:33:07Z).
- **Wall clock start → done:** 2026-12-09T12:29:24Z → 2026-12-09T18:43:29Z — **6h 14m 5s**. Of that, work was effectively bounded by: task created 12:29, promoted to `ready` at 17:02:08, active at 17:02:13, handoff 17:31:48, done 18:43:29.
- **Agents and models per role:**
- Engineer: `codex` agent, model `gpt-6.1-terra`, 1283s elapsed, 8,500,043 tokens, cost not recorded.
- Reviewer: `cursor` agent, model `composer-2.5`, started 17:31:54Z, 73s elapsed, tokens and cost not recorded.
- Routing: `Model router (jev)`, model unknown, 0s.
- PM: `opencode-go/deepseek-v4.1-flash`, 124s, 33,844 tokens, cost 0.
- **Overrides:** `cli_override` and `model_override` were applied at 2026-12-09T17:02:00Z, immediately before the task went `ready`. The exact override values are not recorded in the activity facts.
- **Check gate:** close-out gate completed in 1205s (20m 5s).
- **Token/cost totals:** 8,533,887 tokens recorded across sessions with usage (engineer + PM); reviewer, routing and therefore total cost are not recorded beyond the PM's 0.

## What went wrong

- **First `repoos check` timed out on the local application build.** Resolved by running the standalone build separately (it succeeded) and then re-running the scoped check, which passed. Not a code defect.
- **Standalone dependencies missing.** `landing/` and `user-docs/` are separate deploy projects with their own lockfiles and `node_modules`; both needed their locked dependencies installed before they would build. After install, both built green including the docs `check-llms`, `check-ai-agents` and `check-links` steps.
- **CTO nudge while the handoff gate was running** (17:27:18Z: "held — handoff gate is running"). No action needed; the gate completed and handoff succeeded at 17:31:48Z.
- **Queued handoff message never delivered.** A message was queued at 17:31:48Z, flagged overdue after 60 minutes undelivered (18:32:12Z), and finally dropped at 18:41:19Z because the task was already done. It had no effect on the outcome, but it left a long dead window between handoff and close-out.
- **Close-out gate was slow** — 1205s — but completed without intervention.
- **No production acceptance run.** Deployment is outside the task, so the spec's `curl -sL` checks against live repoos.org and docs.repoos.org were not executed here. Local built artifacts were verified in their place: `landing/dist/index.html`, `landing/dist/llms.txt`, and `user-docs/.vitepress/dist/llms.txt`, `llms-full.txt`, `sitemap.xml`. JSON-LD parsed successfully and named only the six projects. Both robots files allow all paths and point at their sitemaps. Intended production URLs: `https://repoos.org/`, `https://repoos.org/llms.txt`, `https://docs.repoos.org/llms.txt`, `https://docs.repoos.org/built-with-repoos.md`, `https://docs.repoos.org/llms-full.txt`.
- **Minor, accepted by review:** the static no-JS HTML lists the projects twice (the parsed llms bullets plus an appended `<article>` block). Judged harmless for agents. Also noted: the homepage cards got no shot — UI evidence was the docs capture, because the card template itself was unchanged.
- **No Kamrai or unreleased-project leakage** was found in the touched sources or built pages.

## Learnings

- **The landing page already had a static agent fallback, so full SSR was unnecessary.** Extending the existing fallback and letting Vue replace it on mount delivered acceptance criterion #1 with no visual change and no new route. Look for the existing mechanism before reaching for prerendering. Worth a line in `docs/agent-ui-and-preview-conventions.md`.
- **Markdown cannot import TypeScript, so generate-or-guard is the real choice.** The team picked a guarded checked-in copy over a generator, because the docs pipeline indexes actual `.md` sources and the landing check already had a self-check hook. The decision rule — "generate when the consumer can run code, guard when it can't" — belongs in `docs/agent-workflow-rules.md` or the UI conventions doc, since it will recur for every README-adjacent task.
- **Extend an existing build check; don't add a parallel one.** The landing plugin's self-check grew to cover descriptions, labels, links, ordering and additions, so drift between the five copies fails the build rather than being caught by review.
- **Standalone deploy projects need their own dependency install** before any local verification. Worth naming explicitly in the "self-hosted — read before running anything" section of `AGENTS.md` alongside the existing build-staleness rules.
- **Text-only agents are a first-class audience.** A SPA shell is invisible to them regardless of how good the rendered page looks. Any future "agents should know X" requirement should default to static HTML plus `llms.txt`, not client rendering.

## Follow-ups

None recorded — the task's Linked tasks list is empty, and no follow-up tasks were filed during the work.

Two items the reviewer raised were left as suggestions rather than tasks: re-running the spec's `curl`/`grep` acceptance checks against live production after the landing and docs deploys, and an optional JSON-LD parse assertion on built `index.html` (the engineer parsed it manually). Neither was filed as a task.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
