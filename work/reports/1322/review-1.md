---
task: "1322"
pass: 1
at: "2026-12-09T23:45:55.624Z"
agent: reviewer
cli: cursor
model: composer-2.5
branch: feat/built-in-deploy-runner-one-shared-auto-d
state: ok
tree_identity: "1f29a0541:b662b614a6"
---
## Verdict

`needs some work` — `deploy.queueCap` is documented and parsed but never enforced; bookkeeping skip uses the wrong marker baseline.

## Relevance

`still relevant` — Centralizing auto-deploy in RepoOS matches the problem; nothing on `main` supersedes it.

## Evidence

None

## Bugs

- **Class: dead config / unimplemented contract** — `deploy.queueCap` is in `deploy-targets.ts`, `types.ts`, `config.ts`, and `user-docs/configuration.md`, but `deploy-runner.ts` never reads it. A burst of hook/CLI runs still queues without cap (the pile-up class the task cites); only `lockWaitSeconds` bounds wait time.

- **Class: wrong aggregation logic** — `oldestMarkerCommit` in `deploy-runner.ts` returns `commits[0]` (first target in config order), not the oldest marker across pending targets, so the bookkeeping-only skip can use the wrong `git diff` range when per-target markers differ.

No further findings of this class were found after grepping: `src/core/deploy-runner.ts`, `src/core/deploy-targets.ts`, `src/core/config.ts`, `user-docs/configuration.md`, `docs/deploy-runner.md`, `src/core/cross-process-slots.ts`.

## Edge cases

No automated tests cover `publishDevChannel` / `publishCloudflareSite` / `publishAppDownload` (phone + slot-lock regression are covered). `deploy-publish-dev.ts` always appends `_headers`; safe only when `stageSiteCommand` resets the stage each run.

## Suggestions

Document `deploy.queueCap` behavior in `docs/deploy-runner.md` once implemented, or drop the key from user-docs until then. Optional shot for lock-wait UI when `waitingForLockSeconds` is set.

Handoff PNG shows the Auto deploy panel (phone success, dev idle, site skipped), lock-wait copy in fixture, and zero console errors; evidence matches `deployments:autoDeploy` on `default` `/deployments`. Task-file-only merge conflict on close-out is expected per landing checklist.

## Automated verification

- Browser console-error check (handoff evidence): **passed** — No blocking browser console errors in handoff evidence (2026-12-09T23:44:14.916Z).
- Guard negative-test evidence: **skipped** — no check guard rules were materially changed on this branch.

