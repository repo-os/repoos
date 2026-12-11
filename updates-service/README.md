# Project updates service operator runbook

This package is deployed separately from RepoOS and the static landing page. Its dependencies are not core RepoOS runtime dependencies. Do not deploy until the human launch task has provisioned and verified the accounts and completed an end-to-end test with controlled addresses.

## Provision and deploy

1. Create a Neon project in a region supporting Functions and select a production branch. Install and authenticate the Neon CLI. From this directory run `bun install --frozen-lockfile`, then `neon link` and select that project and branch. Linking writes local credentials to ignored files. Never commit them.
2. Create a Resend account, add the sending domain, and publish the exact DNS records provided by Resend: DKIM and SPF records, and a DMARC policy appropriate for the domain. Wait for domain verification. Follow [Resend's domain guide](https://resend.com/docs/dashboard/domains/introduction); DNS values are account-specific.
3. Create a dedicated Resend segment (formerly called an audience) for RepoOS project updates. Record its ID in the deployment environment. Broadcast only to this segment and include Resend's unsubscribe link.
4. Apply `migrations/001_updates.sql` once to the selected Neon database using the Neon SQL editor or `psql` with a secure connection. Back up first. The migration is transactional and creates dedicated tables; don't run it a second time. Apply future numbered migrations in order.
5. Put the following values in a local, access-restricted, gitignored `.env.production` file or supply them to the deployment process through a secret manager. `neon.ts` explicitly forwards these values into the Function deployment; a plain `neon deploy` does not automatically forward arbitrary shell variables. Never put them in the repository or landing bundle. Neon injects `DATABASE_URL` for the linked database; override it with a restricted role if needed. Use a Resend API key with both email sending and contact management permissions.

   - `DATABASE_URL`: Neon Postgres connection string (injected by Neon).
   - `RESEND_API_KEY`: Resend API key.
   - `RESEND_AUDIENCE_ID`: the dedicated segment ID.
   - `RESEND_WEBHOOK_SECRET`: signing secret from the webhook registration.
   - `RESEND_FROM`: verified sender, e.g. `RepoOS <updates@example.org>`.
   - `PUBLIC_CONFIRMATION_ORIGIN`: public HTTPS origin of the deployed Function, without a path.
   - `LANDING_ORIGIN`: exact HTTPS origin of the landing site, e.g. `https://repoos.org`. It is used for CORS and confirmation redirects.

6. With Neon CLI 9.2 or newer, run `neon deploy --env .env.production`. Obtain the invocation URL with `neon functions get updates`. For the first deployment, use a temporary Svix-format `whsec_` signing secret and HTTPS confirmation origin if the final values are not yet known; keep the landing signup and broadcasts disabled. Register the invocation URL's `/webhooks/resend` endpoint in Resend for `contact.updated`, `email.bounced`, and `email.complained`; replace the temporary values with its signing secret and the invocation origin, then deploy again. Wait for old instances to drain before enabling signup. Restrict this Resend account to the updates service: email events and contact subscription state are account-wide, and re-confirming can globally resubscribe an existing contact. Configure the landing build variable `VITE_PROJECT_UPDATES_ENDPOINT` to the Function origin, then deploy the landing site.
7. With controlled addresses, verify pending status and no segment membership before confirmation, confirmation and exactly one active contact afterward, repeated-link behavior, unsubscribe, bounce/complaint delivery, and a broadcast that excludes the unsubscribed address. Inspect provider logs without exposing tokens or secrets. Human provisioning and live verification belong to task #0479; they have not been performed by the implementation tests.

## Operation and rollback

The database is authoritative. A subscription request is rate-limited globally and per normalized email; the global limit can be exhausted by an attacker, so monitor limits and provider usage and add upstream abuse protection if needed. Token links expire after 24 hours. Webhooks are verified against the raw body and deduplicated by delivery ID. An accepted unsubscribe re-applies suppression to an existing confirmed Resend contact before recording the event; a provider failure makes the webhook retryable. Resend automatically suppresses hard bounces and complaints. Preserve webhook delivery logs and retry failed deliveries after outages. A failed confirmation can be retried with the same link; provider operations can have succeeded before a database error, so inspect and reconcile the contact/segment if an error persists. Don't manually add unconfirmed addresses to the segment.

To roll back, first disable the landing signup and pause broadcasts. Restore the previous Function deployment using Neon deployment controls, or disable its Function; leave the webhook enabled where possible to preserve consent events. Retain the database tables and webhook receipts rather than dropping consent history. Reconcile Neon statuses with Resend suppressions and segment membership before restarting broadcasts. To remove the schema after a verified backup and explicit retention decision, drop the token, receipt, and rate-limit tables before subscribers. Rotate any exposed credentials in their provider dashboards.
