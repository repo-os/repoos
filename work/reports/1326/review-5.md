---
task: "1326"
pass: 5
at: "2026-12-10T13:46:24.189Z"
agent: reviewer
cli: claude code
model: haiku
branch: feat/landing-page-must-be-readable-without-ja
state: ok
tree_identity: "fd477a3be:70aeecc6a2"
---
## Verdict
`needs some work` — the `/for-clients` rewrite now sends `/for-clients/` into a redirect loop, and `/for-clients` returns a 307 that the new check rejects.

## Relevance
`still relevant` — production still serves the `data-agent-fallback` stub and 404s `/index.md`, so the fix is needed.

## Evidence
None. The single handoff capture (`landing-page-1.png-1.png`, Built with RepoOS section, JS-enabled desktop, tree 70aeecc6a) is non-blank and shows the cards. It is current, since only bookkeeping changed after it. There is no no-JavaScript capture, and that check can only run after deploy.

## Bugs
- **Class: Worker rewrite to an `index.html` path hits the ASSETS trailing-slash redirect** — `landing/worker.ts:312-313` rewrites `^/for-clients/?$` to `/for-clients/index.html` and returns `env.ASSETS.fetch` unchanged. Production shows the same binding returns `307 location: /` for `/index.html`. Because `/for-clients/` is now in `run_worker_first`, `/for-clients/` (currently a 200 from static assets) matches the regex and redirects to itself, a loop. `/for-clients` returns a 307 to `/for-clients/`, yet `sitemap.xml` lists it and `check-deployed.ts` requires 200. Inferred from the production `/index.html` 307, not reproduced on a deployed Worker. Fix: rewrite to `/for-clients/`.
- No further findings of this class were found after grepping: `landing/worker.ts` (all `ASSETS.fetch` sites and the `/index.html` branch), `landing/wrangler.jsonc` `run_worker_first`, `landing/check-deployed.ts`, `landing/public/sitemap.xml`, `landing/vite-plugin-prerender.ts`.

Verified fixed from pass 4: inline spacing (`joinInlineParts`, `indexMdInlineSpacingFailures`), list-item flattening (`visitListItemBody`), and `run_worker_first` now lists `/index.html`, `/for-clients` and `/for-clients/`.

## Edge cases
- The client still calls `mount()`, so prerendered markup is replaced on load. Not browser-verified for flicker.
- Prerender depends on plugin order: `vite-plugin-llms-txt.ts:433` inserts the stub and `vite-plugin-prerender.ts:53` replaces it. The `closeBundle` guard catches a miss.
- `shared/projects.ts` has six entries; the spec says five. The investigation doc records the decision to keep six.
- `landing/README.md:149` has `npx wrangler deploy`. It predates this branch, so it is not a new bare `npx`.
- Production `/`, `/index.md` and `/for-clients` have not been re-probed on the new build; those are post-deploy checks.

## Could not verify (environment)
- Post-deploy `bun run check-deployed`, no-JS capture of `/`, and the Cloudflare dashboard (#1328, human-gated).
- The mergeability and landable preflight are taken from the server checklist. I did not re-run them.

## Suggestions (non-blocking)
- Remove the `/index.html` branch in `worker.ts`. Its `Vary` lands on a 307 to `/`.
- Delete the llms plugin's stub generation, so prerender owns the mount point.
- Update the spec's "five approved entries" to six, or record the catalogue decision in #1311.
- Add a `/for-clients/` probe to `check-deployed.ts` as well as `/for-clients`.

## Verdict
`needs some work` — the `/for-clients` rewrite now sends `/for-clients/` into a redirect loop, and `/for-clients` returns a 307 that the new check rejects.

## Automated verification
- Browser console-error check (handoff evidence): **passed** — no blocking browser console errors recorded.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-10T13:44:20.028Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

