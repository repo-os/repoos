## TL;DR

Shipped a “Built with RepoOS” section on the landing page (`landing/src/App.vue`, +58/−0) with five cards — divot, Tiao, Neung, Laisen and JaiNotes — using Nick’s approved copy verbatim, public links in a new tab for the four that have one, and no link at all for JaiNotes. It reuses the homepage’s existing `.wrap`/`panel`/eyebrow styles and `--txt-dim`/`--cyan` theme tokens, with a grid that steps 1 → 2 → 3 columns. Review pass 1 verdict: **good to go**; merged as `3dfad52`.

The code was the easy part. Almost the whole 18h 55m wall clock went to a needs-input loop that nobody parked: the engineer correctly refused to invent app copy, and the watchdog/CTO kept restarting it to ask the same question again — 34 watchdog restarts, 22 CTO restarts, 5 transport crashes, and a tool-call schema error that made the questions unaskable. Once Nick added the approved copy and the task was manually held and released, the actual implementation and review took roughly half an hour.

## Outcome

The landing homepage now has a “Built with RepoOS” section placed after the self-development panel and before the problem explanation. A small `builtProjects` data list sits with the other homepage content, and the template renders exactly those five projects: name, one-line description from the approved table, and a link where one exists. JaiNotes has no `url` property, and the anchor is conditionally rendered, so “no public link” is represented by absence rather than an empty or misleading link. The four live links use `target="_blank"` with `noopener noreferrer`.

Styling stays inside the page’s existing system: shared eyebrow and panel treatments, `--txt-dim` for body text and `--cyan` for links, existing Tailwind breakpoints and gaps, flex-column cards so descriptions of different lengths keep the link in a consistent place. The section lives under `<main v-else>`, so it does not leak onto the standalone `/for-clients` page. No other projects appear, and no description was inferred or rewritten.

Final verdict: review pass 1 (`cursor` / `composer-2.5`, 2026-12-07T02:29:58Z) returned state `ok`, `good to go`, with “only bookkeeping merge noise at close-out”. Its one caveat was evidence breadth: the handoff capture showed Classic light at desktop width with the first three cards in frame; dark/Gruvbox and narrow widths were not captured, though the reviewer checked the code path and found the theming inherited from existing homepage blocks. Close-out gate completed in 768s and the branch landed at commit `3dfad52bdee379e6a4785e3efab71b3c21991d6e`.

## Process stats

| Fact | Recorded value |
| --- | --- |
| Created → done | 2026-12-06T14:09:27Z → 2026-12-07T09:04:29Z (18h 55m 2s) |
| Engineering rounds | 1 (round 1, recorded 2026-12-07T02:29:13Z) |
| Review passes | 1 (pass 1, verdict `good to go`) |
| Engineer | `codex` + `gpt-6-luna` (human-set task override, pinned) |
| Reviewer | `cursor` + `composer-2.5` (38s elapsed) |
| Routing | `Model router (jev)`, model unknown, 0s |
| Debugger | `opencode-go/deepseek-v4.1-flash` — 4 sessions: 3 errored (timed out after 180s), 1 finished in 9s |
| Engineer tokens | 23 recorded snapshots from 872,385 up to 18,072,918; no per-round total recorded |
| Cost | not recorded (every cost cell is `—`) |
| Watchdog restarts | 34 (`restarting engineer after 10m with no live process`, one of them after 13m) |
| CTO restarts | 22 (`restart-stalled-agent (fresh)`) |
| Auto-resume ladder | 1/3, 2/3, 3/3, then escalated to needs_input at 2026-12-06T16:17:15Z |
| Crash recovery | 5 events, 2026-12-07T00:14:01Z → 00:35:44Z |
| Gate timings | UI verification failed 2026-12-07T02:02:35Z, passed 02:29:09Z; close-out gate 768s |
| Review → done dwell | 2026-12-07T02:29:59Z → 09:04:29Z (6h 34m 30s) |

Token counts above are the engineer session table’s cumulative snapshots, not a sum; the table’s final row (1,990s, 6,294,131 tokens) is the errored transport exit, so there is no clean single session total to quote.

## What went wrong

**The needs-input loop, and why it couldn’t ask.** From the first turn at 2026-12-06T14:44:47Z the engineer concluded it had no first-party descriptions or link decisions and marked the task needs-input. It was right: the worktree only supported “divot is a macOS menu bar app”, and web results for the other names were ambiguous. What followed was the real failure. Every turn ended with “engineer turn ended without a handoff … exited with code 0”, the watchdog restarted after 10 minutes of silence, the CTO restarted the stalled agent, and the fresh turn re-derived the same blocker and re-asked the same question. The three-strike auto-resume ladder exhausted at 16:17:15Z and escalated to needs_input — and the restarts continued anyway, until the task was manually stopped and held at 2026-12-07T01:24:56Z.

Many of those turns also failed to record the question at all. The stderr shows Codex rejecting the tool call: `failed to parse function arguments: unknown field 'question', expected 'title' or 'options'`. The agent was passing RepoOS’s question payload in the wrong shape; the turn then exited 0 with no handoff and no question attached, so the watchdog saw a stall rather than a blocked agent. It was only at 18:58Z that a turn reported having “corrected the request using RepoOS’s `--questions` option”.

**Transport crashes.** From 00:13:36Z Codex began dying with `rmcp::transport::worker: worker quit with fatal: Transport channel closed … error sending request for url (https://chatgpt.com/backend-api/ps/mcp)`. Crash recovery resumed it twice (1/3, 2/3), then surfaced instead of switching on 3/3 and again on 4/3 and 5/3, because the human-set override (`codex` + `gpt-6-luna`) is pinned. That behaviour is correct by design — it just means a pinned provider that is down keeps failing visibly.

**Orphaned processes and the manual rescue.** At 01:16:08Z RepoOS stopped orphaned engineer pid 54151; at 01:24:34Z it adopted pid 55198; the engineer was then stopped by request and the task held. Nick added the approved copy table at 01:45:29Z and released the task at 01:45:31Z. After that, the work went cleanly: one implementation round, handoff at 02:29:13Z.

**One UI verification failure.** The declared shot for `/` with highlight `#built-with-repoos` failed at 02:02:35Z with two issues: `[missing-target] … matched nothing on /` and `[route] declared route / but the browser landed on /work (login or redirect?)`. The probe had hit the login redirect, so it was screenshotting the work board, not the landing page. It passed on the next attempt at 02:29:09Z: 1 of 1 shot captured, clean console.

**Build environment.** The first landing build couldn’t resolve `esbuild` because the worktree had no `landing/node_modules`; the landing site is a standalone package with its own lockfile. `bun install --cwd landing --frozen-lockfile` fixed it without touching package metadata.

**Queue noise.** A message sat `message_overdue: still queued after 60m without being delivered` at 08:51:16Z, and the CTO nudged “held — handoff gate is running” twice (01:59:36Z, 02:24:36Z) while the gate was in fact running. Neither was a code problem, but both added noise to an already confusing log.

## Learnings

- **A task blocked on a human must be parked, not restarted.** Restarting an agent whose last turn correctly said “I need input” cannot produce progress; it only re-asks and burns tokens (here: 34 watchdog restarts, 22 CTO restarts, and the top recorded token figure of 18,072,918). A needs-input task should be exempt from watchdog/CTO restart until the human answers. This is a rule-shaped lesson: one line in `AGENTS.md` plus the reasoning in `docs/agent-debugging-and-incidents.md`.
- **“Exited 0 with no handoff” is not one failure mode.** Distinguish a genuine stall from a tool-schema rejection. The tell is `failed to parse function arguments` in stderr; the supervisor should surface that string instead of restarting blind, and the fix belongs in the incident catalogue and the restart classifier.
- **Pin semantics worked, and that is worth keeping.** Crash recovery refused to swap models under a human-set override and surfaced at 3/3 rather than silently re-routing. Correct, and worth stating explicitly wherever override behaviour is documented.
- **The landing site is a separate package.** A fresh task worktree needs `bun install --cwd landing --frozen-lockfile` before `landing` can type-check or build; root build commands do not build it. Belongs next to the existing self-hosted build notes in `AGENTS.md` (and/or a landing README).
- **Declared shots must not depend on an auth-gated route.** A `/` shot on a server-owned preview can capture `/work` after a login redirect, which reads as a missing target rather than an auth issue. Worth a line in `docs/agent-ui-and-preview-conventions.md`.
- **Reusing existing tokens and panel styles is why light/dark works without new CSS.** The reviewer could sign off on theme behaviour from code alone because nothing new was introduced. Keep that as the default for landing sections.
- **Model “no link” as absent data, then render conditionally.** JaiNotes is accurate in both content and UI with no special case.

## Follow-ups

None recorded — the task’s Linked tasks section is empty, and no follow-up task was filed for any of the issues above.

Two candidates exist but were not filed: (1) the biggest one, watchdog/CTO handling of needs-input tasks and tool-schema failures, which cost most of this task’s wall clock; (2) the reviewer’s optional mobile-width and dark/Gruvbox capture, explicitly marked “not required for correctness”. Both would be p2/p3 if someone wants them tracked.

<!-- repoos:generated-changes -->
## Changed files

- No changed files.
