---
id: "0848"
title: "For Clients: add a Built with RepoOS project showcase when content is ready"
type: feature
status: inbox
needs_input: true
questions: ["When ready for For Clients: approve which catalogue projects to feature on /for-clients, any client-facing framing (beyond the homepage copy), screenshots, and permission to publish there."]
hold: true
priority: p3
area: landing
assigned_to: human
created_by: njachowski@gmail.com
branch: ""
created_at: "2026-10-19T10:17:15Z"
updated_at: "2026-12-10T16:26:41Z"
---
## Intent
Preserve this deferred human requirement: **repoos.org/for-clients** should eventually include a project showcase so prospective clients can see real software built with RepoOS.

The **repoos.org homepage** already ships a “Built with RepoOS” section with six approved projects (tasks #1311, #1315, #1316). Canonical names, links, and descriptions live in `shared/projects.ts` and appear in docs/README agent catalogues. That homepage work is **complete** and is **out of scope** here.

## Candidate projects
When the human is ready, feature projects from the **same approved catalogue** as the homepage (`shared/projects.ts`), unless the human explicitly chooses a subset for For Clients:

- **DivotBar** — https://divotbar.app — open-source Mac status bar designed around the camera notch.
- **Tiao** — https://tiao.jachowski.fyi — Android travel utility (currencies, time zones, sunrise, local info).
- **Neung** — https://neung.jachowski.fyi — tiny private Android app for calling one person.
- **Laisen** — https://laisen.jachowski.fyi — Thai-first Android app for business documents.
- **JaiNotes** — https://jainotes.jachowski.fyi — native, local-first notes app (offline).
- **WifiPic** — https://wifipic.jachowski.fyi — Android app to photograph a Wi-Fi sign and connect.

Obsolete names from the 2025 draft (Divot, LightingAI, PayoutAudit) are **not** catalogue entries — do not resurrect them unless the human adds new approvals.

## Timing and scope
KIV only — **For Clients (`/for-clients`) showcase only**.

Do **not** duplicate or re-ship the homepage “Built with RepoOS” grid (#1311, #1315, #1316). Navigation already sends For Clients visitors to `/#built-with-repoos` for the full six-project catalogue until a dedicated For Clients section exists.

The human has not approved For Clients–specific copy (layout, which projects to highlight, client-facing framing, testimonials, or publish timing). Do not implement, publish placeholders, or invent descriptions, results, or claims. Resume only once the human supplies or approves content for **this page**.

## Later acceptance criteria
- Add a project showcase **on `/for-clients`** using human-approved content (may reuse facts from `shared/projects.ts`).
- Confirm the final selection, spelling, links, screenshots, descriptions, and permission to publish each project **in the For Clients context**.
- Match the established For Clients and RepoOS marketing design; explain what each featured project does using **verified** information only.

## Prototype context
**Live today:** `repoos.org/for-clients` ships the hero (“Your software. Built with RepoOS.”), process, and use-case sections via `landing/src/components/ForClients.vue`. It does **not** yet include a Built with RepoOS project grid.

**Also live:** the homepage section `#built-with-repoos` shows all six catalogue projects. This task covers only a future For Clients–native showcase when the human is ready.

## Human task

_Assigned to a human, not an AI agent. No `## Notes for AI` is required here; the acceptance criteria are the human's checklist._

## Step-by-step guide
1. When you are ready to ship a For Clients showcase, open `shared/projects.ts` and `landing/src/components/ForClients.vue` to confirm the live homepage catalogue and what the For Clients page already contains.
2. Decide which catalogue projects belong on `/for-clients` (all six or a subset) and approve client-facing copy, layout notes, and screenshots — do not paste secrets into the task.
3. File or unhold an engineer task with that approved content; cite this task (#0848). Scope must be **For Clients only** (homepage grid is already live).
4. After deploy, spot-check `repoos.org/for-clients` and confirm the new section matches approved copy and links.
5. Report back: which projects shipped, deploy date, and whether to close #0848 or keep it held for more content.

## Activity

- 2026-10-19T10:17:15Z · created · njachowski@gmail.com
- 2026-12-10T16:25:24Z · questions, body: Intent (added 2, removed 1)
- 2026-12-10T16:26:02Z · body: Candidate projects (added 8, removed 5)
- 2026-12-10T16:26:09Z · body: Timing and scope (added 3, removed 1)
- 2026-12-10T16:26:15Z · body: Later acceptance criteria (added 3, removed 3)
- 2026-12-10T16:26:20Z · body: Prototype context (added 2, removed 1)
- 2026-12-10T16:26:41Z · body: Step-by-step guide (added)
