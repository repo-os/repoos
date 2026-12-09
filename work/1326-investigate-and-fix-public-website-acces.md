---
id: "1326"
title: Investigate and fix public website accessibility for AI a…
type: feature
status: draft
priority: p2
area: general
assigned_to: ""
created_by: hello@repoos.org
branch: ""
created_at: "2026-12-09T17:51:35Z"
updated_at: "2026-12-09T17:51:35Z"
---
Investigate and fix public website accessibility for AI agents and search crawlers

We have repeatedly encountered accessibility problems when ChatGPT attempts to read the public RepoOS website.

Observed externally on December 10, 2026

- https://repoos.org/ returns a partial textual overview, installation commands and starter prompt, but not the complete marketing landing page or Built with RepoOS section.
- https://repoos.org/llms.txt is inaccessible to ChatGPT's web retrieval system.
- https://repoos.org/robots.txt is also inaccessible.
- https://docs.repoos.org/ and https://docs.repoos.org/llms.txt are successfully retrieved.
- The documentation site appears significantly more discoverable in search results than the main landing page.

Do not assume Cloudflare is the cause. Establish the root cause through actual testing.

Investigation

1. Inspect raw production HTTP responses, status codes, redirects, headers and bodies using curl.
2. Compare responses across standard browser and AI crawler user agents.
3. Check whether the complete landing-page content exists in the initial server-delivered HTML without JavaScript execution.
4. Inspect the Vite build configuration, generated assets, Cloudflare deployment configuration, redirects, headers and SPA fallback behavior.
5. Check Cloudflare AI Crawl Control, managed robots.txt, WAF and bot protection settings if authorized access is available.
6. Compare the landing-page deployment with the working VitePress documentation deployment.

Desired outcome

- The complete marketing landing page, including Built with RepoOS, is readable without JavaScript.
- llms.txt is served directly as UTF-8 plain text.
- robots.txt and sitemap.xml are correctly deployed.
- Provide a full Markdown representation of the landing page at /index.md.
- Generate project listings and factual content from canonical sources shared between the HTML and Markdown representations.
- Permit legitimate AI search and user-initiated crawlers without unnecessarily weakening unrelated security controls.
- Preserve the existing visual design and functionality.

Regression prevention

Add automated build and post-deployment checks verifying:

- Correct HTTP status and content types.
- No unexpected redirects, challenge pages or SPA fallbacks for text resources.
- Presence of the complete project catalogue in raw HTML and Markdown.
- Correct documentation links and current release information.
- Content consistency between human-facing and agent-facing pages.

Document the root cause, evidence, changes made, and any Cloudflare dashboard changes that require human intervention.

Do not mark this task complete solely because the website works in a normal JavaScript-enabled browser.

## Original prompt

Investigate and fix public website accessibility for AI agents and search crawlers

We have repeatedly encountered accessibility problems when ChatGPT attempts to read the public RepoOS website.

Observed externally on December 10, 2026

- https://repoos.org/ returns a partial textual overview, installation commands and starter prompt, but not the complete marketing landing page or Built with RepoOS section.
- https://repoos.org/llms.txt is inaccessible to ChatGPT's web retrieval system.
- https://repoos.org/robots.txt is also inaccessible.
- https://docs.repoos.org/ and https://docs.repoos.org/llms.txt are successfully retrieved.
- The documentation site appears significantly more discoverable in search results than the main landing page.

Do not assume Cloudflare is the cause. Establish the root cause through actual testing.

Investigation

1. Inspect raw production HTTP responses, status codes, redirects, headers and bodies using curl.
2. Compare responses across standard browser and AI crawler user agents.
3. Check whether the complete landing-page content exists in the initial server-delivered HTML without JavaScript execution.
4. Inspect the Vite build configuration, generated assets, Cloudflare deployment configuration, redirects, headers and SPA fallback behavior.
5. Check Cloudflare AI Crawl Control, managed robots.txt, WAF and bot protection settings if authorized access is available.
6. Compare the landing-page deployment with the working VitePress documentation deployment.

Desired outcome

- The complete marketing landing page, including Built with RepoOS, is readable without JavaScript.
- llms.txt is served directly as UTF-8 plain text.
- robots.txt and sitemap.xml are correctly deployed.
- Provide a full Markdown representation of the landing page at /index.md.
- Generate project listings and factual content from canonical sources shared between the HTML and Markdown representations.
- Permit legitimate AI search and user-initiated crawlers without unnecessarily weakening unrelated security controls.
- Preserve the existing visual design and functionality.

Regression prevention

Add automated build and post-deployment checks verifying:

- Correct HTTP status and content types.
- No unexpected redirects, challenge pages or SPA fallbacks for text resources.
- Presence of the complete project catalogue in raw HTML and Markdown.
- Correct documentation links and current release information.
- Content consistency between human-facing and agent-facing pages.

Document the root cause, evidence, changes made, and any Cloudflare dashboard changes that require human intervention.

Do not mark this task complete solely because the website works in a normal JavaScript-enabled browser.

## Activity

- 2026-12-09T17:51:35Z · created · hello@repoos.org
