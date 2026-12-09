---
id: "1321"
title: "Task: Make the \"Built with RepoOS\" projects discoverable…"
type: feature
status: draft
priority: p2
area: general
assigned_to: ""
created_by: hello@repoos.org
branch: ""
created_at: "2026-12-09T12:29:24Z"
updated_at: "2026-12-09T12:29:24Z"
---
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
