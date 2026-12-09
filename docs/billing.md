# Billing (cloud instance only)

app.kladdecms.com sells one paid plan per workspace through [Polar](https://polar.sh), which is the merchant of record:
Polar charges the card, handles VAT and sends the receipts. Self-hosted instances have no billing at all.

## When billing is on

Billing runs when **both** are true:

- `IS_CLOUD_INSTANCE=true`
- `POLAR_ACCESS_TOKEN` is set (a Worker secret)

Otherwise there are no plans, no Polar calls and no limits beyond the instance's own config (`MEDIA_QUOTA_MB`, one
custom domain). Self-hosted instances never call Polar, even with Polar settings present.

| Setting                     | Where                      | What                                                                                                                                    |
| --------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `POLAR_ACCESS_TOKEN`        | Worker secret              | Organization access token: `checkouts:write`, `customer_sessions:write`, `subscriptions:write` (account deletion revokes subscriptions) |
| `POLAR_WEBHOOK_SECRET`      | Worker secret              | The `whsec_…` secret of the webhook endpoint                                                                                            |
| `POLAR_PRODUCT_PRO_MONTHLY` | `wrangler.prod.jsonc` vars | Product id of kladde Pro, monthly                                                                                                       |
| `POLAR_PRODUCT_PRO_YEARLY`  | `wrangler.prod.jsonc` vars | Product id of kladde Pro, yearly                                                                                                        |
| `POLAR_SERVER`              | var (optional)             | `sandbox` talks to sandbox-api.polar.sh; unset is production                                                                            |

## Plans

| Per workspace                             | Free           | Pro                                                  |
| ----------------------------------------- | -------------- | ---------------------------------------------------- |
| Price                                     | $0             | $10 / €10 / 75 kr a month, $90 / €90 / 675 kr a year |
| Entries (on main)                         | 1,000          | 25,000                                               |
| Media storage                             | 500 MB         | 25 GB                                                |
| Public API requests / month               | 5,000          | 500,000                                              |
| Media bandwidth / month                   | 5 GB           | 250 GB                                               |
| MCP                                       | Yes (fair use) | Yes (fair use)                                       |
| History and restore                       | Yes            | Yes                                                  |
| Custom domain                             | No             | 1                                                    |
| Team members (pending invitations count)  | 1 (the owner)  | 25                                                   |
| Branches, change requests, preview tokens | No             | Yes                                                  |

Limits are hard caps with an upgrade prompt. There is no overage billing. The numbers
live in `src/domain/plans.ts`; the landing page repeats Pro's prices in `site/src/lib/pricing.ts`.

Prices are tax-exclusive (the Polar organization's tax behavior is `exclusive`): a Danish buyer pays 75 kr + 25% moms
= 93,75 kr a month, itemised at checkout and on the receipt. B2B buyers with a VAT id get reverse charge from Polar.

The instance admin's own workspaces (owned by a user with `is_instance_admin`) are exempt: unlimited entries, the
larger of `MEDIA_QUOTA_MB` and 25 GB of storage, one custom domain and branches.

## How it works

- **Customer**: a workspace is a Polar customer whose `external_id` is the organization id. Polar creates it at the
  first successful checkout; we never create customers up front. The checkout also carries
  `metadata.workspace_id`, which the subscription inherits, so one person paying for two workspaces still maps
  each subscription to the right workspace.
- **Checkout**: `POST /api/v1/admin/billing/checkout {interval, currency}` (owners only) creates a Polar checkout
  session with both Pro products (the chosen interval first), the currency, the buyer's IP and email, and success/back
  URLs on `/settings?tab=billing`. The currency defaults from the visitor's country (DK → DKK, other EU/EEA →
  EUR, everyone else → USD) and the billing page has a switcher.
- **Customer portal**: `POST /api/v1/admin/billing/portal` returns a one-hour Polar customer portal link (invoices,
  card, monthly ↔ yearly, cancel).
- **Webhook**: `POST /api/v1/billing/webhook`, Standard Webhooks signature (HMAC-SHA256, 5-minute tolerance).
  Subscription events upsert `workspace_plan` (plan, interval, status, current period end, cancel at period end).
  Each row keeps the subscription's `modified_at`, so a replayed or late event never overwrites a newer one, and a
  lapsed second subscription can't downgrade a workspace whose current one is active. Bad signatures get 403;
  everything else, including events we ignore, gets 202.
- **Hot path**: gated writes read the plan from our database with one primary-key query (plan row joined with whether
  an instance admin owns the workspace), at most once per request. Counts (entries, media bytes, domains) come from
  our database. Polar is only called from the checkout and portal routes.
- **Pro**: a row with plan `pro` and status `active`, `trialing` or `past_due` (while Polar retries the card),
  until 3 days after `current_period_end`, so a late renewal webhook doesn't downgrade anyone.

## Gated actions

| Action                       | Free                                       | Error                                     |
| ---------------------------- | ------------------------------------------ | ----------------------------------------- |
| Create an entry (admin, MCP) | Refused at 1,000 entries                   | 402 `plan_limit`, `limit: entries`        |
| Upload media                 | Refused when the bytes don't fit in 500 MB | 402 `plan_limit`, `limit: storage`        |
| Add a custom domain          | Refused                                    | 402 `plan_limit`, `limit: custom_domains` |
| Create a branch (admin, MCP) | Refused                                    | 402 `plan_limit`, `limit: branches`       |
| Create a preview token       | Refused                                    | 402 `plan_limit`, `limit: preview_tokens` |
| Invite a member              | Refused (Pro: at 25 incl. pending)         | 402 `plan_limit`, `limit: members`        |

MCP write tools return the same error as a tool error (`isError: true`, the message as text, the JSON body as
structured content). The version control switch stays available on Free because history and restore are in every
plan; with it on, Free sees history, and branch creation shows a Pro badge and an upgrade prompt.

## Request limits

Public content API requests count per workspace per calendar month in UTC: `/api/v1/w/:workspace/…` and the
same routes on the workspace's custom domain, whatever the response (200, 304, 404) and whether or not the data came
from a cache, because the Worker runs either way. Admin, auth, MCP and `/media` requests don't count.

- **Counting**: one `RequestCounter` Durable Object per workspace (`idFromName(workspaceId)`) keeps a count per month
  and drops months older than about 40 days. Each counted request increments it in `ctx.waitUntil`, after the
  response. The hot path reads memory only; there is no database or Polar call per request.
- **Over the limit**: when an isolate's increment reaches the limit, that isolate remembers the workspace is over for
  60 seconds and answers `429` with `{ error: { code: "request_limit_exceeded", message, requestId } }`,
  `Retry-After` until the 1st of next month (UTC) and `Cache-Control: no-store`. Free's message points to Pro.
  Refused requests aren't counted.
- **Overshoot**: every isolate learns from its own next request, so a workspace can go over by roughly one request per
  active Worker isolate, plus whatever was in flight, then one more per isolate per minute while it stays over.
  In practice that is tens of requests, not thousands.
- **Plan changes**: each isolate caches a workspace's limit for 60 seconds, so an upgrade lifts the limit within about
  two minutes.
- The instance admin's workspaces are never limited, and self-hosted instances don't count at all.

## Media bandwidth

Bytes served from `/media` count per workspace per calendar month in UTC, on the app host
(`/media/<slug>/<id>/<file>`) and on custom domains (`/media/<id>/<file>`), whether the bytes came from R2 or
the edge cache. A 200 counts the file, a 206 the range length, and a 304 or an error counts nothing. `/media` still
doesn't count as an API request.

- **Counting**: the same `RequestCounter` Durable Object keeps a second counter (`b:<month>`), incremented in
  `ctx.waitUntil` with the response's `Content-Length`. App-host cache hits only know the slug, so the slug's
  workspace id is looked up after the response and remembered per isolate.
- **Over the limit**: `429` with `{ error: { code: "media_egress_exceeded", message, requestId } }`, `Retry-After`
  until the 1st (UTC) and `Cache-Control: no-store`. Images on a site simply fail to load; Free's message points to
  Pro.
- **Overshoot**: as for requests, an isolate learns from its own next file, so a workspace can go over by about one
  file per active isolate plus what was in flight. Large files (up to 25 MB each) make that a few hundred MB at worst.
- Same exemptions: the instance admin's workspaces are never limited, and self-hosted instances don't count.

## Downgrades

Nothing is ever deleted.

- An over-limit workspace can read and edit everything, but can't add entries or files until it is under the limit.
- The custom domain keeps serving until the paid period (plus the 3-day grace) is over; then the Cron Trigger
  (`detachLapsed`, every 5 minutes) removes it from Cloudflare and deletes the row. The workspace's app URLs keep
  working. The cron only touches workspaces with a `workspace_plan` row whose `current_period_end` is past: a
  workspace that is on Free without ever having paid (including every domain added before billing existed) is never
  detached, and exempt workspaces never are.
- Version control stays readable: history, existing branches and change requests can be opened, edited, merged and
  closed. New branches and preview tokens are refused. Existing preview tokens keep working.
