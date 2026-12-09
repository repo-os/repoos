# Landing crawler investigation, 2026-12-09 UTC

Requests originated from Singapore. Each block shows curl -L response headers and the first 250 body bytes. User agents are only strings, not verified crawler IPs. No Cloudflare dashboard access was established.

### https://repoos.org/ — Mozilla/5.0

```
HTTP/2 200 
content-type: text/html
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark light" />
    <!-- repoos-theme-boot -->
    <script>"use 
```

### https://repoos.org/ — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 200 
content-type: text/html
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark light" />
    <!-- repoos-theme-boot -->
    <script>"use 
```

### https://repoos.org/llms.txt — Mozilla/5.0

```
HTTP/2 200 
content-type: text/plain
content-length: 5359
cf-cache-status: HIT
cache-control: public, max-age=300, must-revalidate
server: cloudflare

# RepoOS

> Your AI dev team, living in your repo, for CTOs and builders. RepoOS keeps a project's task board in the repository itself: tasks are Markdown files, coding agents work them in isolated Git worktrees, and a person reviews and approves eve
```

### https://repoos.org/llms.txt — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 200 
content-type: text/plain
content-length: 5359
cf-cache-status: HIT
cache-control: public, max-age=300, must-revalidate
server: cloudflare

# RepoOS

> Your AI dev team, living in your repo, for CTOs and builders. RepoOS keeps a project's task board in the repository itself: tasks are Markdown files, coding agents work them in isolated Git worktrees, and a person reviews and approves eve
```

### https://repoos.org/robots.txt — Mozilla/5.0

```
HTTP/2 200 
content-type: text/plain
content-length: 104
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

User-agent: *
Content-Signal: search=yes, ai-input=yes
Allow: /
Sitemap: https://repoos.org/sitemap.xml

```

### https://repoos.org/robots.txt — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 200 
content-type: text/plain
content-length: 104
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

User-agent: *
Content-Signal: search=yes, ai-input=yes
Allow: /
Sitemap: https://repoos.org/sitemap.xml

```

### https://repoos.org/sitemap.xml — Mozilla/5.0

```
HTTP/2 200 
content-type: application/xml
content-length: 154
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://repoos.org/</loc></url>
</urlset>

```

### https://repoos.org/sitemap.xml — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 200 
content-type: application/xml
content-length: 154
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://repoos.org/</loc></url>
</urlset>

```

### https://repoos.org/index.md — Mozilla/5.0

```
HTTP/2 404 
content-length: 0
server: cloudflare


```

### https://repoos.org/index.md — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 404 
content-length: 0
server: cloudflare


```

### https://docs.repoos.org/ — Mozilla/5.0

```
HTTP/2 200 
content-type: text/html
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
vary: Accept
server: cloudflare

<!DOCTYPE html>
<html lang="en" dir="ltr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>RepoOS</title>
    <meta name="description" content="Your AI dev team, living in your re
```

### https://docs.repoos.org/ — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 200 
content-type: text/html
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
vary: Accept
server: cloudflare

<!DOCTYPE html>
<html lang="en" dir="ltr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>RepoOS</title>
    <meta name="description" content="Your AI dev team, living in your re
```

### https://docs.repoos.org/llms.txt — Mozilla/5.0

```
HTTP/2 200 
content-type: text/plain
content-length: 5624
cf-cache-status: HIT
cache-control: public, max-age=300, must-revalidate
server: cloudflare

# RepoOS

> The repo is the operating system.

Current release: v0.5.99 (Dec 7, 2026) — https://github.com/repo-os/repoos/releases

Your AI dev team, living in your repo, for CTOs and builders.

Every page below is also published as raw Markdown at
```

### https://docs.repoos.org/llms.txt — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 200 
content-type: text/plain
content-length: 5624
cf-cache-status: HIT
cache-control: public, max-age=300, must-revalidate
server: cloudflare

# RepoOS

> The repo is the operating system.

Current release: v0.5.99 (Dec 7, 2026) — https://github.com/repo-os/repoos/releases

Your AI dev team, living in your repo, for CTOs and builders.

Every page below is also published as raw Markdown at
```

### https://docs.repoos.org/robots.txt — Mozilla/5.0

```
HTTP/2 200 
content-type: text/plain
content-length: 109
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

User-agent: *
Content-Signal: search=yes, ai-input=yes
Allow: /
Sitemap: https://docs.repoos.org/sitemap.xml

```

### https://docs.repoos.org/robots.txt — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 200 
content-type: text/plain
content-length: 109
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

User-agent: *
Content-Signal: search=yes, ai-input=yes
Allow: /
Sitemap: https://docs.repoos.org/sitemap.xml

```

### https://docs.repoos.org/sitemap.xml — Mozilla/5.0

```
HTTP/2 200 
content-type: application/xml
content-length: 3378
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitema
```

### https://docs.repoos.org/sitemap.xml — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 200 
content-type: application/xml
content-length: 3378
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
server: cloudflare

<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitema
```

### https://docs.repoos.org/index.md — Mozilla/5.0

```
HTTP/2 404 
content-type: text/html
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
vary: Accept
server: cloudflare

<!DOCTYPE html>
<html lang="en" dir="ltr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>404 | RepoOS</title>
    <meta name="description" content="Not Found">
    <meta name="g
```

### https://docs.repoos.org/index.md — GPTBot/1.2 (+https://openai.com/gptbot)

```
HTTP/2 404 
content-type: text/html
cf-cache-status: HIT
cache-control: public, max-age=0, must-revalidate
vary: Accept
server: cloudflare

<!DOCTYPE html>
<html lang="en" dir="ltr">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>404 | RepoOS</title>
    <meta name="description" content="Not Found">
    <meta name="g
```

## Findings and remaining verification

The raw production home response contains `data-agent-fallback`, generated from `llms.txt` by `landing/vite-plugin-llms-txt.ts`, rather than the actual Vue page. It does not contain the Built with RepoOS catalogue. Thus the full page is **not** present without JavaScript. The checked-in template starts with an empty mount point; the Vite plugin inserts the partial fallback at build time. The worker returns that same overview for `Accept: text/markdown` at `/`, explaining why a Markdown-preferring fetch sees the overview instead of the page. VitePress builds rendered HTML for docs, which explains the observed difference in page content without JavaScript. It does not by itself explain the reported inability of ChatGPT's retrieval system to access individual text files.

From this network both tested user-agent strings returned the same statuses and content types, without redirects or a `cf-mitigated` header. Differences in `cf-cache-status` reflect cache hits and misses, not demonstrated bot blocking. These requests do not prove the result from OpenAI's fetcher IPs or other regions. Production returned 200 for both sites' root, llms, robots and sitemap, and 404 for both index.md endpoints. Landing's robots permits all agents. Its sitemap currently lists only `/`, although `/for-clients` is a public page.

The landing Vite config builds home and clients entries; `public/robots.txt` and `public/sitemap.xml` are copied as assets, while the llms plugin generates the fallback and `llms.txt`. The Worker routes `/`, `/llms.txt`, selected redirects, `/api/*` and downloads first; robots and sitemap go to static assets. `not_found_handling` is `404-page`, not an SPA catch-all. There are no landing `_headers` or `_redirects` files in `public`. The Worker adds cache control to llms responses and routes `/docs`, `/AGENTS.md`, `/.well-known/llms.txt` and `/llms-full.txt` to explicit redirects. The docs Worker runs first on all requests and negotiates Markdown against its generated assets; its VitePress build renders the page and generates its sitemap. These settings do not establish the cause of the reported retrieval failures.

The current Vue catalogue contains six entries, including WifiPic. The five-entry description in #1311 predates the current page. Preserving the existing page requires retaining all current entries and deriving any new representation from the same source.

Cloudflare AI Crawl Control, managed robots, WAF, bot protection and cache rules were not inspected: no authorized dashboard or account connection was available. A human with account access must inspect these settings and relevant Security Events for the affected requests, and supply evidence before any narrow rule change can be justified. No dashboard value or change is asserted here. A production deployment and requests from the affected retrieval system are also needed to verify any eventual fix. The branch now prerenders the Vue home page and derives Markdown from that same render, routes text resources through the Worker, and includes a post-deployment probe (`cd landing && bun run check-deployed`). Production has not yet been deployed or rechecked.
