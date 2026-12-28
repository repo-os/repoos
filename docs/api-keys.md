# API keys in RepoOS features

RepoOS never stores provider API keys in `repoos.toml` or any other tracked
file. Keys live in the gitignored `.env` at the repo root (via
`setDotEnvSecret`), or in a harness auth store the provider adapter already
reads.

Named **project** environments (registered in `.repoos/environments.json`) use
a separate management API and `repoos secrets` CLI. Their values are plaintext
in gitignored dotenv files, not encrypted at rest. The UI and API are write-only
for values; they return metadata only. Those routes reject `REPOOS_*` and fixed
provider credential names, and keep provider saves on
`POST /api/model-providers/:id/key` unchanged. Project values are injected only
into explicitly bound local child processes; environment selection and
deployment bindings do not sync or publish credentials to providers. See
`user-docs/environment-and-secrets.md`.

## How to add a feature that needs a key

1. **Register the provider** in `MODEL_PROVIDERS` (`src/core/providers/spend.ts`)
   with a **fixed** `envVar` name (for example `REPOOS_OPENROUTER_API_KEY`).
   Do not expose that name as a user-editable setting.
2. **Save only through** `POST /api/model-providers/:id/key`, which calls
   `setDotEnvSecret` — the same path the Model providers tab uses.
3. **Read** with `readProviderKey` (`src/server/routes/model-providers.ts`) so
   boot-time env, in-process updates after save, and harness fallbacks stay
   consistent.
4. **UI:** masked input (`type="password"`), a real `placeholder` attribute,
   save **only** on an explicit Save action, and status text of **Saved** /
   **Not set** / **Ready** — never echo the secret or show the env var as a
   free-text field. The server reads an empty key as "clear", so the UI refuses
   a Save with nothing pasted; only an explicit Clear sends an empty value
   (#1253).
5. **Tests:** use fake values only (for example `sk-test-fake-0803`). Assert that
   saving a key does not modify `repoos.toml` or any tracked path.

## Incident (2026-10-16, task #0803)

A TypeSafe Jev key was pasted into Model routing’s old “API key variable” field.
That value was written to `model_routing.credentialEnv` in `repoos.toml` and
committed locally. The key was deactivated; the commit was not pushed. **Never**
paste a live key into a task, chat, or config field — only into the masked
`.env` save flow.

## Grok Build driver wake

The Grok Build (driver wake) provider row stores `REPOOS_GROK_BUILD_API_KEY`
through the masked Model providers API. You can also save it with
`repoos driver wake-key grok-build` (hidden terminal input, or pipe it on
stdin). Create a dedicated personal key at
<https://grok.com/dashboard/api-keys> with the **Run agents** permission and a
short expiry: it can act on all cloud agents owned by that account. The RepoOS
server needs outbound HTTPS access to `api.cursor.com`.

Clearing the Grok Build key disables only a registered `grok-build:` wake.
`command:`, `codex-thread:` and `claude-rc:` wakes keep delivering. Registering
one of those after a Grok wake was disabled also delivers, and the recorded
Grok failure stays until a Grok wake is registered again.

After `409 agent_busy`, RepoOS polls `GET /v1/agents/<id>`. Agent status
`ACTIVE` or `IDLE` is steerable; `ARCHIVED` is a permanent failure.

Grok Build has no idempotency key for follow-up runs. A timeout can happen
after the service accepted a wake, so retrying may deliver the same batch twice.
