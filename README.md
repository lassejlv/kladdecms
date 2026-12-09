# kladdecms

A minimal, fast headless CMS on Cloudflare Workers.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/lassejlv/kladdecms)

The button copies this repository to your GitHub or GitLab account, creates a D1 database and an R2 bucket in your Cloudflare account, asks for `ADMIN_EMAIL` and `BETTER_AUTH_SECRET`, applies the database migrations and deploys the Worker to workers.dev. Open its URL and sign up with `ADMIN_EMAIL`: that first account is the admin. See [Self-hosting](#fresh-install-in-another-account) for the details.

One Worker: a [Hono v5](https://hono.dev) API under `/api`, and a TanStack Start app shell (the future admin UI) for everything else. Services, errors and validation use [Effect](https://effect.website) v4; data lives in Cloudflare D1 through Drizzle ORM; users sign in with Better Auth (email + password), and each user gets their own workspace.

## Setup

Requires [Bun](https://bun.sh).

```sh
bun install
cp .dev.vars.example .dev.vars    # then set BETTER_AUTH_SECRET (openssl rand -base64 32) and ADMIN_EMAIL
bun run db:migrate:local           # apply drizzle/ migrations to the local D1
```

## Develop

```sh
bun run dev         # http://localhost:5173, runs in the Workers runtime via the Cloudflare Vite plugin
bun run typecheck   # wrangler types --check + tsc
bun run lint        # biome
bun run test        # vitest inside workerd against a local D1
bun run test:pg     # the same suite on Postgres (TEST_POSTGRES_URL, default postgres://kladde:kladde@localhost:5432/kladde)
bun run e2e:pg      # Playwright on Postgres (wrangler.postgres.jsonc)
```

There are three Wrangler configs. `vite dev` and `vite build` use `wrangler.jsonc` unless `WRANGLER_CONFIG` names another:

- `wrangler.jsonc`: the self-host template on D1, which the Deploy to Cloudflare button deploys. `vite dev`, the tests, the D1 e2e and `wrangler types` use it too. It binds only `DB` (D1) and `STORAGE` (R2) and holds no ids from our account.
- `wrangler.prod.jsonc`: production (app.kladdecms.com on Postgres through Hyperdrive, routes, Email Sending, billing). `bun run deploy:prod` builds and deploys it.
- `wrangler.postgres.jsonc`: Postgres for local development and the Postgres e2e, and the template for self-hosting on Postgres.

After changing `wrangler.jsonc`, run `bun run cf-typegen` and commit `worker-configuration.d.ts`. Settings and bindings that only `wrangler.prod.jsonc` or `.dev.vars` set are typed as optional in `src/env.d.ts`.

## Database

An instance runs on D1 (the default) or on PostgreSQL through Hyperdrive. The design is in `docs/database.md`. The schema's source of truth is `src/db/schema.sqlite.ts`; `src/db/schema.pg.ts` and `src/db/schema.ts` are generated from it. To change it:

```sh
bun run db:schema          # regenerate the Postgres schema and the per-instance selector
bun run db:generate        # writes a new SQL migration to drizzle/ (D1) and drizzle-pg/ (Postgres)
bun run db:migrate:local   # applies the D1 one locally
```

Review the generated SQL before applying it remotely with `bun run db:migrate:remote` (D1) or `DATABASE_URL=… bun run db:migrate:pg` (Postgres). CI fails when the generated schema or either migration folder is out of date. Data migrations (backfills) are written by hand, once per dialect.

### Self-hosting on PostgreSQL

Any Postgres 14+ that Cloudflare can reach works: Neon, Supabase, RDS, or your own.

1. Create the database, then apply the schema: `DATABASE_URL=postgres://… bun run db:migrate:pg`.
2. Create a Hyperdrive config with **caching disabled**, so the admin always reads its own writes: `wrangler hyperdrive create kladdecms --connection-string="postgres://…" --caching-disabled`. Optionally create a second one with caching on for public reads and bind it as `DB_CACHED`.
3. In `wrangler.postgres.jsonc`, put the Hyperdrive id on the `DB` binding. Set `DB_REGION` to where the database runs (it fills `X-Kladde-StorageRegion`), and set `BETTER_AUTH_URL` and the R2 bucket.
4. `wrangler secret put BETTER_AUTH_SECRET -c wrangler.postgres.jsonc` and `wrangler secret put ADMIN_EMAIL -c wrangler.postgres.jsonc`.
5. `WRANGLER_CONFIG=wrangler.postgres.jsonc bun run build && wrangler deploy`.

For local development on Postgres, `WRANGLER_CONFIG=wrangler.postgres.jsonc bun run dev` connects to `localConnectionString` in that file.

### Moving an instance between D1 and Postgres

`bun run db:copy` copies every table, parents first, into an **empty** database that already has the schema, then compares both sides:

```sh
DATABASE_URL=postgres://… bun run db:migrate:pg              # the target's schema
bun run db:copy --from d1:<database_id> --to postgres          # a D1 database → DATABASE_URL
bun run db:copy --from postgres --to d1:<database_id>          # back: the target D1 needs its migrations applied
bun run db:copy --from d1 --to postgres --verify-only          # only compare
```

- **Endpoints:**
  - `d1` (the DB binding in `wrangler.jsonc`) or `d1:<id>`, through the D1 API with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (D1 Edit).
  - `sqlite:<file>` for a local D1 file.
  - `postgres` (`DATABASE_URL`) or `postgres:<url>`.
- **Verification:** each table's row count and a SHA-256 over its normalised rows must match on both sides. Timestamps are compared as epoch ms, booleans as 0/1, and JSON is re-serialised. Any mismatch makes the command exit non-zero.
- **Output:** the tool prints table names, counts and the verdict, never row data.
- **Downtime:** for a live instance, freeze writes first (`MAINTENANCE_READONLY`), copy, switch the binding, then lift the freeze.
- **D1 is not atomic here:** the D1 API has no multi-request transaction, so a failed copy into D1 leaves rows behind. Start again from a fresh database. D1's Time Travel has no Postgres equivalent; use your provider's point-in-time recovery.

## Deploy

Production runs at **https://app.kladdecms.com**: Worker `kladdecms` on a Cloudflare custom domain, on Neon Postgres `kladdecms-prod` in aws-eu-central-1 (Frankfurt) through the Hyperdrive configs `kladdecms-prod` (`DB`, caching off) and `kladdecms-prod-cached` (`DB_CACHED`); all of it is in `wrangler.prod.jsonc`. It ran on D1 until 2026-12-09, and the D1 databases `kladdecms-weur` and `kladdecms` are kept as backups. The apex `kladdecms.com` and `www` temporarily 302-redirect to the app until the landing page ships. The old `https://kladdecms.lassejlv.workers.dev` URL still serves the Worker and is listed in `TRUSTED_ORIGINS`, so Better Auth accepts requests from it; auth cookies and redirects use `BETTER_AUTH_URL`.

### Redeploy

Authenticate Wrangler (`wrangler login`, or `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` with Workers Scripts Write and D1 Write), then:

```sh
DATABASE_URL=… bun run db:migrate:pg   # only when drizzle-pg/ has new migrations; review the SQL first
bun run deploy:prod         # WRANGLER_CONFIG=wrangler.prod.jsonc vite build, then wrangler deploy
```

`wrangler deploy` deploys whatever `vite build` built last (the Cloudflare Vite plugin points Wrangler at `dist/server/wrangler.json`), so always deploy production through `bun run deploy:prod`. `wrangler deploy --config wrangler.prod.jsonc` would skip the build and bundle `src/server.ts` without the app. `bun run deploy` is the self-host deploy: it applies D1 migrations to the database in `wrangler.jsonc`, which is a placeholder in this repository, so it stops there.

Secrets live on the Worker, never in the repo. Rotate or change them with `wrangler secret put BETTER_AUTH_SECRET` / `wrangler secret put ADMIN_EMAIL`.

### Fresh install in another account

The Deploy to Cloudflare button at the top does all of this: it creates the D1 database and R2 bucket from `wrangler.jsonc`, prompts for the two secrets (described in `package.json` → `cloudflare.bindings`), and sets up Workers Builds with `npm run build` as the build command and `npm run deploy` (D1 migrations, then `wrangler deploy`) as the deploy command, so every push to your copy redeploys it. By hand, on D1 (for Postgres, see "Self-hosting on PostgreSQL"):

1. `wrangler d1 create kladde` and put the returned `database_id` in `wrangler.jsonc`. The R2 bucket (`bucket_name`) is created on the first deploy.
2. `cp .dev.vars.example .dev.vars` and set `ADMIN_EMAIL` and `BETTER_AUTH_SECRET` (`openssl rand -base64 32`).
3. `bun run build && bun run deploy --secrets-file .dev.vars`. A Worker that doesn't exist yet can't take `wrangler secret put`, so the first deploy brings its secrets along; later deploys are `bun run build && bun run deploy`.
4. Open the Worker's workers.dev URL and sign up with `ADMIN_EMAIL`.

What the template leaves out, and how to add it:

- **URL.** Without `BETTER_AUTH_URL`, the instance's URL (auth cookies, media links, the MCP resource) is the origin each request came in on. Set `BETTER_AUTH_URL` in `vars` once the instance has a custom domain, and list any other origin it is reached on in `TRUSTED_ORIGINS`.
- **Mail.** Without an `EMAIL` `send_email` binding and `MAIL_FROM`, password reset and verification mail is logged as not sent instead of failing the request. Self-hosted sign-up needs no mail.
- **Storage region header.** Set `D1_REGION` and `R2_REGION` to where the database and bucket live (`wrangler d1 info kladde`, `wrangler r2 bucket info kladde-media`).
- **Cloud mode, custom domains and billing** (`IS_CLOUD_INSTANCE`, `CF_SAAS_TOKEN`, Polar, the `REQUEST_COUNTER` Durable Object) are for the hosted instance; see `wrangler.prod.jsonc` and `docs/billing.md`.

## Instance modes and workspaces

- **Self-hosted** (default, `IS_CLOUD_INSTANCE` unset or `false`): only `ADMIN_EMAIL` can sign up, and only while no user exists. Email verification is optional.
- **Cloud** (`IS_CLOUD_INSTANCE=true`): anyone can sign up with email and password. They must verify their email before signing in. Set it with `wrangler secret put IS_CLOUD_INSTANCE` (value `true`). It isn't in `wrangler.jsonc`, so the repo default stays self-hosted, and a secret survives every deploy. The hosted instance at app.kladdecms.com runs in cloud mode.

Every user, admins included, gets a personal workspace (a Better Auth organization) at sign-up, and owns it. The session carries the active workspace. Every collection and entry belongs to one workspace, and the services scope every query to it. `ADMIN_EMAIL`'s account is flagged `isInstanceAdmin`, which grants nothing extra yet. Sign-in, sign-up, password reset and verification requests are rate limited per client IP (`cf-connecting-ip`), with the counters stored in D1.

Mail (verification, password reset) goes out through Cloudflare Email Sending (the `EMAIL` `send_email` binding) from `MAIL_FROM`. The zone needs Email Sending onboarded; the `cf-bounce` MX/SPF/DKIM and `_dmarc` records come from that. Set `MAIL_TRANSPORT=capture` (local dev, tests) to keep mail in memory instead.

| Var                 | Default              |                                                                              |
| ------------------- | -------------------- | ---------------------------------------------------------------------------- |
| `IS_CLOUD_INSTANCE` | unset (self-hosted)  | Optional Worker secret; `true` opens sign-up and requires email verification |
| `MAIL_FROM`         | unset (mail off)     | Sender address, must be on an onboarded domain; needs the `EMAIL` binding    |
| `MAIL_TRANSPORT`    | `cloudflare`         | `capture` keeps mail in memory                                               |
| `BETTER_AUTH_URL`   | the request's origin | Base URL for auth, cookies and email links                                   |
| `TRUSTED_ORIGINS`   | none                 | Extra origins Better Auth accepts                                            |
| `CF_SAAS_TOKEN`     | unset                | Optional Worker secret; turns on custom domains in cloud mode                |

## Custom domains (cloud)

On the hosted instance, each workspace can serve its public content API from a subdomain it owns, such as `content.example.com`:

1. Go to Settings → Custom domain, enter the hostname and choose Add domain.
2. At your DNS provider, add the record it shows: `CNAME content.example.com → customers.kladdecms.com`. If the domain is on Cloudflare, set the record to DNS only (grey cloud).
3. Cloudflare checks the record and issues a certificate, usually within a few minutes. kladde re-checks every 5 minutes, or choose Refresh. The status moves from Pending to Active.

The custom domain then serves the published entries of one project at its root (the default project unless you pick another in its settings), with the same responses and cache headers as `/api/v1/w/:workspace/p/:project`:

```sh
curl https://content.example.com/entries?collection=posts&limit=2
curl https://content.example.com/collections/posts/entries/hello-world
```

The workspace's files are served there too, at `/media/<id>/<filename>`, with the same caching, ranges and headers as `/media/<workspace>/<id>/<filename>` on the app. While the domain is active, the API returns media URLs on it, and the admin shows it as the public API base. The app URLs keep working.

Only the public read API and media answer there. The admin, auth and MCP routes don't, and any other path returns 404.

Limits:

- Use a subdomain. Apex domains (`example.com`) can't take a CNAME, and proxying an apex needs Cloudflare Enterprise.
- One domain per workspace for now.
- `*.kladdecms.com` and other kladde hosts are reserved.
- If the hostname already serves traffic elsewhere, the settings page also lists optional TXT/HTTP records. Add those first so the certificate is ready before you move the CNAME.

Removing the domain deletes it from Cloudflare, and the API stops answering there within a minute.

Self-hosted instances don't have this feature. It is built on Cloudflare for SaaS and needs the following:

- The zone's fallback origin, as an originless proxied record (`customers AAAA 100::`).
- Workers routes: `*/*` and `customers.<zone>/*` go to this Worker; `<zone>/*` and `*.<zone>/*` have no Worker, so the zone's own hosts keep their Workers.
- `CF_ZONE_ID` and `CUSTOM_DOMAIN_TARGET` vars.
- `CF_SAAS_TOKEN`, a zone-scoped token with SSL and Certificates Write and Zone Read, set with `wrangler secret put CF_SAAS_TOKEN`.

## MCP server

kladdecms is a remote MCP server at **`https://app.kladdecms.com/mcp`** (Streamable HTTP). It speaks MCP 2026-07-28 and also serves 2025-era clients that open with `initialize`. Clients connect with OAuth 2.1: they discover the server through `/.well-known/oauth-protected-resource/mcp`, register through a Client ID Metadata Document or dynamic client registration, and then send you through sign-in and a consent screen. There you pick the workspace the client may use and approve or deny the scopes.

| Scope           | Allows                                                                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `content:read`  | `list_projects`, `list_collections`, `get_collection`, `list_entries`, `get_entry`                                                                    |
| `content:write` | Everything above, plus `create_project`, `create_collection`, `update_collection`, `create_entry`, `update_entry`, `publish_entry`, `unpublish_entry` |

The collection and entry tools take an optional `project` (a slug from `list_projects`); without it they act in the workspace's default project. `create_project` is for admins and owners, like the collection tools.

Access tokens last 10 minutes and are bound to `https://app.kladdecms.com/mcp`, to you, and to the workspace you approved. Refresh tokens rotate, are stored hashed in D1, and can be revoked at `POST /api/auth/oauth2/revoke`.

### Claude (claude.ai and the desktop app)

Settings → Connectors → Add custom connector. Name it `kladdecms`, set the URL to `https://app.kladdecms.com/mcp`, then Connect. Sign in, pick the workspace and approve.

### Claude Code

```sh
claude mcp add --transport http kladdecms https://app.kladdecms.com/mcp
```

Then run `/mcp` in Claude Code, pick `kladdecms` and authenticate in the browser.

### Cursor

Add the server to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project), then click Connect next to it in Settings → MCP:

```json
{ "mcpServers": { "kladdecms": { "url": "https://app.kladdecms.com/mcp" } } }
```

### MCP Inspector

```sh
npx @modelcontextprotocol/inspector
```

Choose Streamable HTTP, enter `https://app.kladdecms.com/mcp` and connect. It runs the same OAuth flow.

## API

Errors always have the shape `{ "error": { "code", "message", "issues"?, "requestId"? } }` where `code` is `validation_failed` (400), `unauthorized` (401), `forbidden` (403), `not_found` (404), `conflict` (409), `too_large` or `quota_exceeded` (413), `unsupported_type` (415) or `internal` (500). `issues` lists `{ path, message }` for validation failures. `requestId` repeats the response's `X-Kladde-RequestId`.

### Auth

Better Auth is mounted at `/api/auth/*`, e.g. `POST /api/auth/sign-up/email`, `POST /api/auth/sign-in/email`, `POST /api/auth/sign-out`. The session cookie authorizes the admin API. Other useful endpoints: `POST /api/auth/request-password-reset` `{ email, redirectTo }` and `POST /api/auth/reset-password` `{ token, newPassword }`, `POST /api/auth/send-verification-email`, and `POST /api/auth/organization/set-active` `{ organizationId }` to switch workspace.

### Instance and account: `/api/v1`

| Method | Path        |                                                                                                                      |
| ------ | ----------- | -------------------------------------------------------------------------------------------------------------------- |
| GET    | `/instance` | Public. `{ cloud, signupOpen }`                                                                                      |
| GET    | `/me`       | Session. `{ user: { id, email, name, isInstanceAdmin }, workspaces: [{ id, name, slug, role }], activeWorkspaceId }` |

### Admin (session required, acts in the active workspace): `/api/v1/admin`

Collections and entries belong to a **project** (see [docs/projects.md](docs/projects.md)). Admin routes act in the project picked by `?project=<slug>`, else the `kladde_project` cookie set by `POST /project`, else the workspace's default project.

| Method | Path                               |                                                                                                                                                                                        |
| ------ | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/projects`                        | List projects with collection and entry counts → `{ data, current }`                                                                                                                   |
| POST   | `/projects`                        | Create a project `{ slug, name, description? }` (admin or owner)                                                                                                                       |
| GET    | `/projects/:project`               | One project                                                                                                                                                                            |
| PATCH  | `/projects/:project`               | Change `{ slug?, name?, description? }` (admin or owner)                                                                                                                               |
| DELETE | `/projects/:project`               | `?confirm=<name>`: delete it with its collections and entries, on main; never the default project (admin or owner)                                                                     |
| POST   | `/project`                         | Switch project `{ slug }` (`null` is the default project); sets the `kladde_project` cookie                                                                                            |
| GET    | `/collections`                     | List collections                                                                                                                                                                       |
| POST   | `/collections`                     | Create `{ slug, name, fields }`                                                                                                                                                        |
| GET    | `/collections/:collection`         | Get by slug                                                                                                                                                                            |
| PATCH  | `/collections/:collection`         | Update `{ name?, fields? }`                                                                                                                                                            |
| DELETE | `/collections/:collection`         | Delete with its entries                                                                                                                                                                |
| GET    | `/collections/:collection/entries` | List entries (`?status=draft\|published&limit&cursor`)                                                                                                                                 |
| POST   | `/collections/:collection/entries` | Create a draft `{ slug, data }`                                                                                                                                                        |
| GET    | `/entries/:id`                     | Get an entry                                                                                                                                                                           |
| PATCH  | `/entries/:id`                     | Update `{ slug?, data? }` (`data` is replaced whole)                                                                                                                                   |
| DELETE | `/entries/:id`                     | Delete                                                                                                                                                                                 |
| POST   | `/entries/:id/publish`             | Publish                                                                                                                                                                                |
| POST   | `/entries/:id/unpublish`           | Back to draft                                                                                                                                                                          |
| GET    | `/media`                           | List files, newest first (`?q=<filename>&kind=image\|video\|audio\|document&projectId&limit&cursor`) → `{ data, nextCursor, total, storage: { usedBytes, quotaBytes, maxFileBytes } }` |
| POST   | `/media?filename=<name>`           | Upload one file: the raw bytes as the body, with `Content-Type` and `Content-Length` → 201 with the file                                                                               |
| GET    | `/media/:id`                       | One file plus `usage`: the entries whose media fields point at it                                                                                                                      |
| PATCH  | `/media/:id`                       | Update `{ alt }` (`null` clears it)                                                                                                                                                    |
| DELETE | `/media/:id`                       | Delete; 409 while entries use it, unless `?force=true`, which also clears it from them                                                                                                 |
| GET    | `/custom-domains`                  | Cloud only: `{ data, limit }`                                                                                                                                                          |
| POST   | `/custom-domains`                  | Cloud only: add `{ hostname }`                                                                                                                                                         |
| PATCH  | `/custom-domains/:id`              | Cloud only: `{ project }` points the domain at a project's slug; `null` is the default project                                                                                         |
| POST   | `/custom-domains/:id/refresh`      | Cloud only: pull the status from Cloudflare                                                                                                                                            |
| DELETE | `/custom-domains/:id`              | Cloud only: remove here and in Cloudflare                                                                                                                                              |

Field types: `text` (`maxLength?`), `markdown`, `number` (`integer?`, `min?`, `max?`), `boolean`, `date` (ISO 8601), `reference` (`collection`: an entry id in that collection), `slug`, `media` (`accept?`: `image`, `video`, `audio` or `document`; the id of a file in the workspace's library). Every field has `name`, optional `label` and `required`. Entry `data` is validated against the collection's fields; unknown keys are rejected.

### Public (published entries of one project, cacheable): `/api/v1/w/:workspace/p/:project`

The same routes without `/p/:project` (`/api/v1/w/:workspace/...`) serve the workspace's default project. A custom domain serves the project it points at, at its root.

| Method | Path                                     |                                                                                 |
| ------ | ---------------------------------------- | ------------------------------------------------------------------------------- |
| GET    | `/entries`                               | Newest first, `?collection=<slug>&limit=1..100&cursor` → `{ data, nextCursor }` |
| GET    | `/entries/:id`                           | One entry by id                                                                 |
| GET    | `/collections/:collection/entries/:slug` | One entry by slug                                                               |

Media fields come back expanded: `{ id, url, filename, mime, size, width, height, alt }`, or `null` when empty.

## Media

Files live in the R2 bucket `kladdecms-media` (binding `STORAGE`) under `w/<workspaceId>/<mediaId>/<safe-filename>`; the `media` table in D1 holds the metadata. The admin's Media page is the library (upload by drop or picker with per-file progress, search, alt text, Copy URL, delete with usage); media fields in the entry editor pick from it or upload in place.

- **Upload.** The Worker streams the request body straight into R2 at its declared length (no presigned URLs, nothing buffered). The type must be on the allowlist (PNG, JPEG, GIF, WebP, AVIF, SVG, PDF, MP4, MP3/M4A/AAC/WAV/OGG/WebM/FLAC audio, plain text, Markdown, JSON) and the file's first bytes must match it. Image width and height are read from the header bytes while streaming.
- **Limits.** `MEDIA_MAX_FILE_MB` per file (default 25 → 413 `too_large`) and `MEDIA_QUOTA_MB` per workspace (default 1024 → 413 `quota_exceeded`), both optional vars. A type outside the allowlist is 415 `unsupported_type`.
- **Delivery.** Every file is public at `<BETTER_AUTH_URL>/media/<workspace slug>/<media id>/<safe-filename>`; the random id makes it unguessable. Responses carry `Cache-Control: public, max-age=31536000, immutable`, an `ETag` (`If-None-Match` → 304) and `Accept-Ranges` (`Range` → 206, for video). The Worker answers repeat requests from the Cache API, so they touch neither D1 nor R2; the edge copy lives a day, which bounds how long a deleted file keeps resolving in other locations. Every file except PDFs is served with a sandboxing `Content-Security-Policy` and `nosniff`, because uploads share the app's origin. Query strings are ignored (and kept out of the cache key), which leaves `?w=…` free for image transforms later.
- **Delete.** Removes the row, then the R2 object and the local cache entry. Without `force`, a file that entries use is refused.

## Read-only maintenance

`npx wrangler secret put MAINTENANCE_READONLY` with the value `true` freezes every write in seconds (a secret change deploys a new version), for work such as moving the database. Reads keep working: the admin, the public API, custom domains, media and the MCP read tools. Writes get `503` with `Retry-After: 120` and `{ "error": { "code": "read_only", … } }`:

- POST, PUT, PATCH and DELETE on the API, auth (sign-in, sign-up, sign-out) and OAuth
- MCP write tools, as a tool error
- uploads
- the custom-domain cron, which skips its run

As a backstop, the D1 wrapper refuses any statement that would change durable data during the freeze. Session expiry refreshes and auth rate-limit counters are the exception: they may be dropped, so signed-in admins keep reading. `npx wrangler secret delete MAINTENANCE_READONLY` ends the freeze.

## Read replication

The production database has D1 read replication on. Every request reads through one D1 session (the Sessions API), chosen in `d1SessionFor` (`src/services/request-context.ts`):

- **Public reads** without a bookmark (the public API, custom domains, media) start on the nearest replica (`first-unconstrained`).
- **The admin** reads its own writes. Every write hands the browser the bookmark of its session in an HttpOnly `kladde_d1` cookie, and later requests continue from it, so any replica they hit has seen those writes. Reads don't touch the cookie, so a slow read can't put an older bookmark over a newer one. A browser that has a bookmark uses it for media and public API previews too.
- **MCP, auth, OAuth and discovery** start on the primary (`first-primary`). Their clients carry no cookie, and an OAuth code a consent just wrote must exist for the token request that follows.
- Writes always go to the primary. Cron jobs and code outside a request use the binding directly, which is the primary.

A self-hosted instance without replication behaves exactly as before: every session is served by the primary.

## Response headers

Every response from the Worker (API, public API on custom domains, media, `/mcp`, auth and pages) carries:

- **`X-Kladde-RequestId`**: unique per request. It is Cloudflare's `cf-ray` when present, otherwise a UUID. Error JSON repeats it as `error.requestId`, and the Worker logs one JSON line per request with it (`requestId`, `method`, `host`, `path`, `status`, `storageRegion`, `ms`), so `npx wrangler tail --search <id>` finds the request. An incoming `X-Kladde-RequestId` is never reused as the id; when it is a short token (`[A-Za-z0-9_.:-]`, up to 128 characters) it is logged as `parentId`.
- **`X-Kladde-StorageRegion`**: where the response's data was read from, as a Cloudflare region code: `WNAM`, `ENAM`, `WEUR`, `EEUR`, `APAC` or `OC`. Media files report the R2 bucket's location (`R2_REGION`, `WEUR` here), including edge-cache hits. Everything else reports the region of the D1 instance that served the request's queries (`meta.served_by_region`). Drizzle's typed selects return no meta, so a public read also runs a `select 1` at the start of its session to learn which replica it got. Otherwise the header shows the D1 primary's region (`D1_REGION`, `WEUR` here). `UNKNOWN` means the var is unset. Set both vars in `wrangler.jsonc` to your database's and bucket's locations.

Both headers are set after any Cache API lookup, so a cached file never replays an old id and the cached copy holds neither. The public API (`Access-Control-Allow-Origin: *`) and media list both in `Access-Control-Expose-Headers`, so browser clients can read them.

## Languages

The admin speaks English, Danish, Swedish, Norwegian Bokmål, German, Dutch, French and Spanish. It starts in the visitor's language (account setting, then cookie, then `Accept-Language`, then country) and anyone can switch in Settings → Account or on the sign-in pages. Dictionaries live in `src/i18n/messages/`; see [src/i18n/GLOSSARY.md](src/i18n/GLOSSARY.md) for how to add a string and the terms each language uses.

## License

[MIT](LICENSE)
