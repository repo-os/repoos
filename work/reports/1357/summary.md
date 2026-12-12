## TL;DR

Task 1357 closed the iOS gap left by the shared Android emulator work. RepoOS now ships a shared-iOS-host guide, links it from generated agent instructions for both new and existing projects, and records why heavy-job accounting still does not count a booted simulator. It took six engineering rounds and seven review passes, survived four failed handoffs and a model swap after a provider quota error, and landed as `d1da93f` with a successful release.

## Outcome

The task shipped a new user-docs guide, `user-docs/shared-ios-host.md`, covering the shared-host rules: reuse one persistent simulator per project or host, never create one per run, allow only one user at a time, reset app state instead of recreating the device, and never touch another project's simulators. It includes the exceptional `simctl erase` case that JaiNotes needed before a full UI run, plus a reference wrapper with `start`/`stop`/`status` that targets one explicit UDID and holds a kernel advisory lock across a complete test command; the lock survives `exec` and is released when its holders exit.

`src/commands/init.ts` now points iOS projects at the guide through both instruction paths: fresh scaffolds and projects that already have RepoOS instructions. Re-init offers the guidance on its own, stays behind the existing interactive opt-in, and is idempotent when the guide is already present. A table-driven test in `src/ui-app/tests/init-scaffold.test.ts` covers fresh scaffolds, unmarked existing projects, already-initialized variants and repeated initialization.

Related examples were made safe for shared hosts. `docs/previews.md`, `user-docs/configuration.md` and `user-docs/mac-runner-evidence.md` now use an explicit owned UDID for build destinations, app operations, preview lifecycles and screenshots instead of the generic `booted` target, and the recipes account for the wrapper lock. The docs navigation entry uses the existing inline GitHub SVG rather than VitePress's external icon fallback.

The heavy-job criterion allowed "or the task records why not." The guide records the exception: iOS has no check marker equivalent to Android's, so a booted-simulator probe without an admission marker could block the very check that uses the device at a heavy-job limit of one.

Final verdict: review pass 7 returned **good to go — the acceptance criteria are addressed**. The close-out gate completed in 1660s (~27m 40s), and the task released successfully on 2026-12-12T07:25:38Z. The guide is explicit that no live simulator session was performed and that the wrapper is a reference; tools that ignore the lock cannot be coordinated.

## Process stats

- **Engineering rounds:** 6 — rounds 1–5 on codex / gpt-6.1-terra, round 6 on cursor / composer-2.5.
- **Review passes:** 7, all github copilot / default. Passes 1–6 returned "needs some work"; pass 7 returned "good to go". Reviewer sessions took 47–83s each.
- **Wall clock:** created 2026-12-11T14:46:03Z, done 2026-12-12T07:25:38Z — 16h 39m 35s total. The agent run itself (ready→active 2026-12-12T02:26:27Z to done) was 4h 59m 11s. The close-out gate alone took 1660s.
- **Tokens:** the recorded engineer session (codex / gpt-6.1-terra, 3619s) used 80,534,933 tokens before ending in a provider quota/rate-limit error. Reviewer and routing token counts are not recorded, and the cursor round's token count is absent from the recorded table.
- **Cost:** not recorded for any role.
- **Restarts/swaps:** one model swap — codex / gpt-6.1-terra to cursor / composer-2.5 for round 6, after the Codex session errored on its usage limit.
- **Routing:** 10 model-router sessions (Model router (jev), model "unknown"), all 0s.

## What went wrong

- **Six consecutive "needs some work" reviews, each exposing a real class of bug.** Pass 1 found the existing-project init path omitted the guide. Pass 2 found that previously initialized projects were skipped on re-init and that `booted` in docs examples could operate on another project's simulator. Pass 3 found preview and screenshot recipes touching the shared device without the lock. Pass 4 found preview teardown bypassing the lock and screenshots deadlocking against a lock already held by the foreground preview. Pass 5 found recipes launching an app without building or installing the current worktree and declaring only `xcrun` in `requires` while invoking `ios-sim`. Pass 6 found captures taken immediately after launch, before the app rendered. Each class was fixed in the following engineering round; pass 7 found none.

- **Four failed handoffs.** At 03:09:49 a ui-review handoff failed because the engineering report draft `.repoos/engineering-report-drafts/1357.md` was missing; it was restored. At 04:29:01 a ui-review handoff failed at verification because DNS could not resolve `api.iconify.design` for VitePress's external icon; the navigation was switched to the existing inline GitHub SVG. At 04:49:12 a task-file handoff failed verification by timing out waiting for the browser capture; it passed after recapture. At 05:41:39 the engineering report draft was reported missing again and was restored for the retry.

- **Two "shots: failed — browser capture cancelled" notes** at 03:24:01 and 04:49:11, resolved by later successful captures.

- **Provider quota exhaustion.** The recorded codex / gpt-6.1-terra engineer session ran 3619s and ended with a Codex usage-limit error. Round 6 continued under cursor / composer-2.5.

- **CTO nudge at 02:49:26** was held because the handoff gate was running; no intervention was needed.

- **Weak screenshot evidence.** The declared shots repeatedly showed the docs homepage rather than the new guide or sidebar. Reviewers flagged this every pass as a non-blocking suggestion, and it was still true in the final pass. `needs_input` was raised at several points in the log (02:52:37, 03:23:53, 04:05:01, 04:49:03, 06:48:14); the recorded facts do not state the reasons.

- **Final timing mitigation is approximate.** Pass 7 accepted a five-second delay before capture but noted it "remains approximate" and asked a human to examine the recurring pattern.

## Learnings

- **Instruction registration has multiple delivery paths.** Fresh scaffolds, the existing-project appendix and re-init can each miss guidance independently. Test all of them with one table-driven suite. This belongs next to the init-scaffold tests and in `docs/agent-workflow-rules.md`.
- **`booted` is unsafe on a shared host.** Every device-touching command — build, install, launch, screenshot, terminate — must name the owned UDID. The new guide covers this; `docs/previews.md` should stay the reference for recipe authors.
- **Lock scope must match the action.** A lock held only around launch is useless; preview teardown needs it, and a screenshot must not wait on a lock held by the preview it is capturing. This belongs in `docs/previews.md`.
- **Launch does not mean ready.** A fixed delay can still capture a launch screen; prefer an app-readiness check. This is the reviewer's outstanding non-blocking suggestion.
- **Heavy-job accounting needs a check marker, not a device probe.** Counting a booted simulator without knowing which check owns it can deadlock a limit-of-one queue. Record that rule in the heavy-job/resource documentation under `docs/` (or a line in `AGENTS.md`).
- **Docs-site verification must not depend on an external icon CDN.** A DNS failure can fail an otherwise clean handoff; inline assets are safer. Belongs in the docs-site conventions.
- **The handoff contract requires the report draft at its path.** It went missing twice across restarts; the recovery step (restore the draft, rerun the scoped check, retry) belongs in `docs/agent-workflow-rules.md`.
- **Quota exhaustion is an operational reality.** The mid-run model swap kept the task moving without changing scope.

## Follow-ups

None recorded — no follow-up tasks were filed. The reviewer's non-blocking suggestions (replace the five-second screenshot delay with an app-readiness check, and capture the guide and sidebar for human review) remain unaddressed.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
