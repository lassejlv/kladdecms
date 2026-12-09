# Database: D1 or PostgreSQL

Status: design for LAS-441. Each **instance** runs on exactly one backend, picked by config:
`DB_DRIVER=d1` (default, the `DB` binding) or `DB_DRIVER=postgres` (a `HYPERDRIVE` binding in front of any
Postgres: Neon, Supabase, RDS, self-run). app.kladdecms.com stays on D1. There is no per-workspace routing,
so the backend is fixed for the life of an isolate.

## Boundary: where dialect differences live

Services keep writing one set of Drizzle queries. Drizzle's query builder (select/insert/update/delete,
`returning`, `onConflict*`, `db.query.*.findFirst`) behaves the same on both dialects. What differs is
confined to four places:

1. **Tables.** `src/db/schema.ts` exports the table objects the services import. It re-exports either the
   SQLite tables (`src/db/schema.sqlite.ts`, the source of truth) or the Postgres tables
   (`src/db/schema.pg.ts`, generated). It picks once, at module load, from `env.DB_DRIVER`
   (`cloudflare:workers`). Both export the same names and the same JS column keys. Services are typed
   against the SQLite types; the CI run on Postgres is what keeps the runtime honest.
2. **The `Db` port** (`src/services/db.ts`). `createDb(env)` returns a Drizzle instance for the driver:
   `drizzle-orm/d1` over the request's D1 session, or `drizzle-orm/postgres-js` over a per-request
   `postgres(env.HYPERDRIVE.connectionString)` client that is closed in `waitUntil`. Its other members:
   - `run(query)`: the one place errors are classified. A unique violation is `UNIQUE constraint failed`
     on SQLite and SQLSTATE `23505` on Postgres.
   - `atomic(build)`: replaces every direct `d.batch([...])`. On D1 it is `batch`; on Postgres it is one
     `transaction` that runs the built statements in order. Callers get the same result array either way.
   - The read-only maintenance guard and the StorageRegion bookkeeping.
3. **SQL fragments** (`src/db/dialect.ts`). The handful of raw `sql` snippets go behind named helpers
   with one implementation per dialect:
   - `jsonText(col, path)`: `json_extract` vs `->>`
   - `fieldReferences(...)`: `json_each` vs `jsonb_array_elements`
   - `containsInsensitive`: `like … escape` (ASCII case-insensitive) vs `ilike`
   - `epochMs(col)`: the integer column vs `(extract(epoch from col)*1000)::bigint`
   - `abortUnless(cond, message)`: see transactions below
4. **Better Auth.** `drizzleAdapter(db, { provider: "sqlite" | "pg", schema })` receives the selected table
   map.

## Schema: one source, two modules, CI-checked

`schema.sqlite.ts` is written by hand. `bun run db:schema` introspects it with Drizzle's
`getTableConfig` and writes `schema.pg.ts`, a committed file, using a fixed mapping:

| SQLite                           | Postgres                                   |
| -------------------------------- | ------------------------------------------ |
| `text`                           | `text`                                     |
| `text({mode:"json"})`            | `jsonb`                                    |
| `integer`                        | `integer`                                  |
| `integer({mode:"boolean"})`      | `boolean`                                  |
| `integer({mode:"timestamp_ms"})` | `timestamp(3) with time zone`, mode `date` |
| `default(unixepoch ms)`          | `defaultNow()`                             |

Primary keys, composite keys, unique constraints and indexes, foreign keys with their `onDelete`, `notNull`
and literal defaults are copied, as are `$defaultFn`/`$onUpdate` (JS-side, so dialect-free). CI runs
`db:schema --check` and fails if the generated file is stale, so the two modules cannot drift.

## Migrations: two folders

- `drizzle/`: SQLite/D1, unchanged, applied with `wrangler d1 migrations apply`.
- `drizzle-pg/`: Postgres, starting from one baseline `0000` generated from `schema.pg.ts`. No Postgres
  instance exists yet, so the D1 history (including its data backfills) is not replayed. Applied with
  `bun run db:migrate:pg` (drizzle-kit migrate, `DATABASE_URL`).

A schema change means: edit `schema.sqlite.ts`, run `bun run db:schema`, then `drizzle-kit generate` for
both configs. Data migrations are written per dialect by hand. CI runs `drizzle-kit generate` for both
configs and fails if either would produce a new migration.

## D1-only features and their Postgres counterparts

- **Batches vs transactions.** D1 batches are atomic, and the code relies on that in four places:
  - the version-control merge and apply guards (`change-requests`, `history`), which abort the batch with
    `json('main moved')`
  - media delete plus reference checks
  - collection and entry writes with their commits
  - the personal-workspace bootstrap

  On Postgres, `atomic` is a real transaction, and `abortUnless` becomes `('main moved')::jsonb`, which
  raises and rolls back the same way. Guards that compare `id:updatedAt` use `epochMs` so both dialects
  produce the same string.
- **Sessions API and read replicas vs Hyperdrive.** D1 keeps `d1SessionFor`: replicas for public reads,
  bookmarks for the admin. Postgres has no bookmarks; read-your-writes comes from the primary itself. The
  `HYPERDRIVE` config must have **caching disabled**, because cached `SELECT`s would break the admin's own
  reads. An optional second binding, `HYPERDRIVE_CACHED` (caching on), is used for exactly the requests
  `d1SessionFor` sends to `first-unconstrained`: public API, custom domains and media without a bookmark.
- **Time Travel vs backups.** D1 Time Travel (30-day restore to a bookmark) has no generic equivalent; use
  the provider's PITR (Neon restore or branches, Supabase PITR, RDS snapshots). The read-only maintenance
  freeze (`MAINTENANCE_READONLY`) and `db:copy` (below) work on both.
- **JSON.** On D1, JSON is `text` that Drizzle parses; on Postgres it is `jsonb` and the driver parses it.
  Either way services see objects. Key order inside `jsonb` is not preserved, which is irrelevant for field
  data. Snapshot diffs compare by key.
- **Booleans and timestamps.** D1 stores 0/1 and epoch milliseconds; Postgres stores `boolean` and
  `timestamptz(3)`. Both surface as `boolean` and `Date`. Millisecond precision is kept, so cursors
  (`createdAt` + id) and `updatedAt` guards round-trip exactly.

## Better Auth and the MCP OAuth tables

The tables are the same ones (user, session, account, verification, organization, member, invitation,
rate_limit, jwks, oauth_*), generated like the rest. Better Auth gets `provider: "pg"`. The
`@better-auth/oauth-provider` tables (clients, consents, refresh and access tokens) keep their JSON columns
as `jsonb`. JWKS private keys stay encrypted with `BETTER_AUTH_SECRET`. Rate limiting stays in the database.

## X-Kladde-StorageRegion

D1 keeps reporting `meta.served_by_region`. Hyperdrive returns no region, so on Postgres the header is the
configured `DB_REGION` (e.g. `WEUR` or `eu-central-1`), or `UNKNOWN` when it is unset. Media still reports
`R2_REGION`.

## Performance budget

Postgres through Hyperdrive costs one round trip from the Worker to the database region per query, the
same shape as D1's primary. The budget: on Postgres, uncached public reads stay within **1.5×** the D1
handler time when the client is near the database. Public reads through `HYPERDRIVE_CACHED` stay within
the same order as D1 replicas: tens of ms in Europe and the US. The measurement uses the same 6-round
Globalping run plus `wrangler tail` handler times as LAS-437. It needs a real Postgres reachable through
Hyperdrive (the CI container can't measure edge latency), so the live check waits on a connection string
from Lasse.

## Phases

1. **Port, no behaviour change.** Split the schema into `schema.sqlite.ts` plus the `schema.ts`
   re-export; add `Db.atomic` and `dialect.ts`; move the batches and raw fragments behind them. D1 only;
   the existing suite passes untouched.
2. **Postgres.**
   - `DB_DRIVER`, the `HYPERDRIVE` binding (`localConnectionString` for dev), and the generated
     `schema.pg.ts` with its CI check.
   - `drizzle-pg/`, the pg dialect implementations and Better Auth `pg`.
   - CI runs all of vitest and e2e on both backends, with a Postgres service container.
   - README: self-hosting on Postgres.
3. **Data move.** `bun run db:copy --from d1 --to postgres` and the reverse:
   - FK-ordered inserts.
   - Per-table row counts plus a SHA-256 over normalised rows. Timestamps go to epoch ms, booleans to 0/1,
     JSON is canonicalised.
   - Rows are never printed.
