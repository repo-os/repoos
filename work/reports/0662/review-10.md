---
task: "0662"
pass: 10
at: "2026-12-16T12:32:09.198Z"
agent: reviewer
cli: opencode
model: opencode-go/deepseek-v4.1-flash
branch: feat/authorized-serve-path
state: ok
tree_identity: "b227d9fa3:"
---
Repeated review classes: Earlier passes repeatedly flagged provider capability forwarding, fallback handling in the authorization gate, repository/instance isolation and its negative tests, and proof of URL expiry. Forwarding is now committed on HEAD (`45a75833d`); effective-provider fallback is committed; and the merged `main` code requires `REPOSITORY_ID`, hashes it into the key, and keeps the optional prefix, with negative tests that fail if either isolation check is removed. Those classes are fixed. Expiry replay remains a local verifier with live-bucket confirmation tracked as #1369. A human should note that fixes arrived incrementally and through merging `main`, so only the final committed tree is reviewed here.

## Verdict
good to go — All prior defect classes are fixed on committed HEAD; authz, short-lived redirects, and isolation look sound.

## Relevance
still relevant — Cloud attachment reads still require live per-request authz, short-lived signed URLs, and repository/instance isolation; this diff provides them.

## Evidence
None — server-only behavior; the `src/ui-app` diff only changes auth tests, so no UI capture applies.

## Bugs
None found

No further findings of this class were found after grepping: task/story/input attachment routes, `attachment-reference.ts`/`input.ts` resolvers, resilient wrapper, storage registry/fallback resolution, Neon key mapping/presign/private-bucket checks, SigV4 signer, auth store/session middleware, server auth middleware, docs, and tests.

## Edge cases
- The expiry test validates emitted `X-Amz-Expires`, signature, and a local replay check; actual Neon rejection of an expired signature still awaits #1369.
- `temporaryUrl` checks only the current key; objects under legacy keys fall back to direct provider reads rather than a redirect.
- Auth-disabled provider availability resolves against the work base even for input requests (availability is credential-only today).
- `docs/neon-object-storage.md` still says cross-repository/instance isolation is future slice 5 work.
- Report source commit `b227d9fa3` has tree `d441638e3`, matching HEAD's code tree; HEAD only adds `work/reports/0662/round-2.json`.

## Suggestions (non-blocking)
- Fix the stale isolation sentence in `docs/neon-object-storage.md`.
- Add a route-level test asserting an authenticated cloud download returns 302 with a signed `Location`.
- Consider issuing redirects for legacy-key objects too.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

