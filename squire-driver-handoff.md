# Squire driver hand-off (written 2026-12-13 ~09:45 Singapore time)

You are taking over as the **driver** of the RepoOS project **squire** (Squire & Co.) from Claude. Read this whole file, then run `repoos driver brief` in `~/code/squire` on the Mac mini.

## Where things are
- Machine: Mac mini M4, `ssh nick@mini`. Project: `~/code/squire`. RepoOS UI: https://mini.tailc0c173.ts.net (server on 127.0.0.1:7564, LaunchDaemon `fyi.jachowski.squire.repoos`). Engineer worktrees: `~/code/squire-worktrees/`.
- Product: a family-ride app. Family app and Driver app on Android and iOS (**Android Driver is the top priority**), plus a Bun/TypeScript API on Postgres (PGlite locally, Neon later). Languages: English, Thai, Vietnamese, Indonesian. Light/dark with a sun/moon toggle. Domains: squire / squire-app / squire-api .jachowski.fyi. Friends beta first.
- The owner (Nick) is in Singapore. Start each message to him with `[HH:MM]` Singapore time (`TZ=Asia/Singapore date +%H:%M`), no city name. Plain English, no infra jargon ("no test job was running", not "gate container").

## The new AI-driver feature (read this)
RepoOS 0.5.103 added **driver registration** so the board knows an agent is driving:
- `repoos driver brief` prints a live board brief: next actions for you, the board, held tasks, recent merges. Start every shift with it, plus `docs/driver-notes.md` in the RepoOS repo. The brief is generated from live state, so it is never stale. Memory, summaries and loop prompts are hints only; re-read `repoos list` and `repoos landable <id>` before acting on a task.
- `repoos watch --needs-driver --as <your-name>` (run in the background) registers you as the listening driver and exits with an alert when a review is landable, an engineer crashed, a task needs input or a close-out failed. Use `--once` to exit after the first batch. This replaces polling. `repoos driver register --as <name>` and `repoos driver unregister` do the same explicitly. Registration is advisory and expires 90 s after the last heartbeat. Setting `driver.expected` makes the board warn when nobody is listening.
- **It does not work on squire yet.** The squire server (started 2026-12-13 01:10) is older than the command-line tool; register answers "Driver registration unavailable: Not found" and the brief says "Driver: no driver". Fix: restart the squire server (it is the LaunchDaemon `fyi.jachowski.squire.repoos`; I never tested the restart command, so check how it was installed first) at a moment when engineers can be interrupted, then register. I did not do it because it interrupts all running engineers; ask Nick or do it when few tasks are active.
- Meanwhile I use my own board watcher: `/tmp/squire-watch.sh` on the mini (exits with `WAKE: ...` on a landable review, needs-input task, or 30 minutes idle; it also commits a dirty `repoos.toml`). `/tmp` may be cleared; recreate it if missing, or just use `repoos watch --needs-driver`.
- Standing order from the RepoOS repo's `docs/driver-notes.md`: keep engineers busy, never sit idle, fix broken things instead of waiting. For squire tonight Nick said take it easy (see below).

## Standing orders from Nick (squire)
- Land "good to go" reviews with `repoos done <id>` and install Android builds on his phone **without asking**.
- Phone install: `bash scripts/deploy-phone.sh all` (phone at 100.117.244.33:5555 over Tailscale). It fails with "Connection refused" if wireless debugging is off; then just tell Nick. It disconnects adb afterwards. Agents use the emulator only; the phone is touched only via that script.
- A dirty `repoos.toml` on main blocks `repoos done` ("Main clean" fails). Standing OK: `git add repoos.toml && git commit` with the Co-Authored-By line. Also commit stray task-file bookkeeping if it is the only other dirty file. Nick wants RepoOS to do this itself; a proposal text was given to him (not filed).
- Machine load: Nick said about 3-4 active tasks. `maxActiveTasks` does not limit manual `repoos start`, so self-limit. Never invent resource gates; the only start gate is RepoOS's `pressureGuard`.
- Agents: squire's engineer was Codex `gpt-6.1-terra`; Nick has since switched it to **luna** after using his weekly reset. Reviewer, PM, CTO = GitHub Copilot `gpt-6-luna` (Copilot must use luna only). **Claude Code is paused in all RepoOS projects until 2026-12-15T03:00Z.** Opencode-go out of usage for a couple of days. Cursor is not authenticated on the mini. The allowlist lives in `~/.config/repoos/allowlist-groups/main.toml` (machine-local; don't hand-edit).
- Never: enter passwords or codes (Nick types them); deploy, buy domains or accounts automatically; make nick an admin; delete non-squire simulators (JaiNotes' simulator is not ours); commit to the RepoOS repo's main without an explicit ask; move #0008 (landing page) to ready until Nick says so; touch the macOS "bun data access blocked" prompt (leave it denied).

## RepoOS commands I rely on
`repoos new "T" --type feature|bug|chore --priority p0-p3 --area a,b --depends-on ids --body - < file` (body needs Problem, Acceptance criteria, Notes for AI; add Desired UX for UI tasks; use "iOS" not "iPhone" or the human-step checker trips). `repoos mv <id> ready`, `start <id>` (only ready or paused tasks), `pause`, `hold --reason`, `message <id> "..."`, `send-back <id> --message "..."` (review to active with an engineer restart), `review again <id>`, `landable <id>`, `done <id>`, `handoff-status <id>`, `override`, `agents`, `stats`. `repoos done` is the only way to land; never `mv done`. Over ssh, zsh breaks on some strings, so write a script, `scp` it to `/tmp`, run `ssh nick@mini 'zsh -lc "bash /tmp/x.sh"' </dev/null`. macOS has no `timeout`; BSD sed differs (use perl).
After another task lands, a task can conflict with main: `repoos mv <id> active`, message the engineer to merge main (keep both sides, regenerate API clients with the repo generator, scoped check, hand off), then fresh review.

## Board at hand-off (verify live)
Done: #0001, #0003-#0007, #0010-#0018, #0020, #0021, #0023-#0029, #0031-#0035, #0038, #0041 (animated splash and new logos), #0044 (API hardening).
- **#0022 Tap to contact** (phone and preferred WhatsApp/LINE/Zalo/Telegram channel): active, engineer fixing blocking review bugs. Big diff (63 files). Needs fresh review then land, then install on phone.
- **#0036 Tappable invite links** (open the Driver app from a link): active; handoff failed because the engineering report draft is missing. Engineer was told to write the report sections and hand off. It also needed an `invite-web` check step, which I committed to main's `repoos.toml`. Its human half is #0037/#0040 (below).
- **#0019 Trip priorities** (Must vs Flexible, conflict warnings): in review, handoff passed; check `repoos landable 0019` (it had merge conflicts earlier; may need sync and a fresh review).
- **#0039 Evidence screenshots** for the native apps: in review ("needs some work" earlier), engineer was restarted via send-back; check it.
- **#0042 i18n audit** and **#0043 accessibility pass**: paused on purpose to ease load; resume with `repoos start <id>` when Nick wants.
- Inbox/held: #0002 (vision, needs Nick), #0008 (landing page: do not ready), #0009 (phone sign-in, later), #0030 (CARTO key, not needed), **#0037 / #0040 human steps** for invite links (domain, hosting, Apple/Android app association details): assigned to Nick, held; they depend on #0036. Ask Nick about them when he is up.
- Open question to Nick: whether the new logos should also replace the launcher (home screen) icons. I kept icons out of #0041; if yes, file a follow-up.

## Watch out for
- Engineers sometimes sit "active" with no agent running (happened overnight). Check `repoos agents`; if empty, `repoos start <id>` (active tasks restart) or `send-back` for review tasks.
- A fresh review must follow any new commit ("review report predates the latest handoff"). Use `repoos review again <id>`.
- Evidence screenshots (#0039) time out under load; the iOS and Android shot commands are in `repoos.toml`.
- Test API for the phone: `~/squire-test-server/` (PGlite, `https://mini.tailc0c173.ts.net:8443/_codes` shows invite codes, URL in `~/.config/squire/phone-api-url`). Invite codes are 6 characters (shown ABC-DEF).

## What comes next
1. Land #0019, #0039, #0022, #0036 as they go green, installing on the phone after Android-affecting landings.
2. Restart the server and register as driver (above).
3. Resume #0042 and #0043 when load allows; both are defect-fix chores.
4. Ask Nick about launcher icons and the invite-link human steps (#0037, #0040).
5. Before the friends beta: real hosting for the API (Neon), the landing page (#0008, only on his go-ahead), phone sign-in (#0009).
6. Commit-attribution line for any commit you make: `Co-Authored-By: <your model> <noreply@anthropic.com>`.
