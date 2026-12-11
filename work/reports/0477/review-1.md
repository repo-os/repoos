---
task: "0477"
pass: 1
at: "2026-12-11T17:13:32.933Z"
agent: reviewer
cli: github copilot
model: default
branch: feat/build-neon-functions-double-opt-in-updat
state: ok
tree_identity: "a5db99ee8:"
---
## Verdict
needs some work — active subscribers are told to check for a confirmation email that was not sent.

## Relevance
still relevant — #0478’s signup is on `main`, but the updates service has not landed.

## Evidence
None

## Bugs
- **Class: subscription response-contract** — `updates-service/functions/service.ts` returns `{ ok: true, status: "pending" }` even when an existing subscriber is active and no email is sent. The landing caller treats this as success and tells them to check their inbox. Return a response consistent with the caller’s supported duplicate states, or make the message neutral.
No further findings of this class were found after grepping: `updates-service/functions/service.ts`, `updates-service/functions/service.test.ts`, `landing/src/components/ProjectUpdatesSignup.vue`, `landing/README.md`

## Edge cases
A Resend operation can succeed before a database commit fails, leaving provider state ahead of Neon; the runbook documents retry and reconciliation.

## Suggestions
Consider cleanup/retention for expired token and rate-limit rows, and upstream abuse protection for the shared global rate limit.

## Automated verification

- Browser console-error check (handoff evidence): **skipped** — UI handoff browser verification did not apply to this task.
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

