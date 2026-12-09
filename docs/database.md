# Database: D1 or PostgreSQL

Each **instance** runs on one backend, chosen by config:

- `DB_DRIVER` unset or `d1` (the default): the `DB` binding is a D1 database.
- `DB_DRIVER=postgres`: the `DB` binding is Hyperdrive in front of any Postgres (Neon, Supabase, RDS, self-run).

app.kladdecms.com runs on Postgres (`wrangler.prod.jsonc`, deployed with `bun run deploy:prod`); the self-host template `wrangler.jsonc` runs on D1. The backend is fixed for the life of an isolate; there is no per-workspace
routing.

## Boundary: where dialect differences live

Services write one set of Drizzle queries. Drizzle's builder behaves the same on both dialects, covering
select, insert, update, delete, `returning`, `onConflict*` and `db.query.*.findFirst`. What differs lives
in four places:

1. **Tables**: `src/db/schema.ts` (generated) re-exports the SQLite tables (`schema.sqlite.ts`, the source
   of truth) or the generated Postgres tables (`schema.pg.ts`). It picks once at module load, from
   `env.DB_DRIVER` (`src/db/driver.ts`). Both modules have the same export names and column keys. Services
   are typed against SQLite, and running the whole suite on Postgres in CI keeps the runtime honest.
2. **The `Db` port** (`src/services/db.ts`):
   - `databaseFor(env)`: `drizzle-orm/d1` over the request's D1 session, or `drizzle-orm/postgres-js` over a
     postgres.js client. There is one client per request, closed in `waitUntil` once it is answered;
     Workers can't share sockets across requests.
   - `requestDatabase(env)`: for code built once per isolate (Better Auth). It resolves the current
     request's database on every use.
   - `atomic(db, build)` / `Db.atomic`: a D1 `batch`, or a Postgres `transaction` that runs the statements
     `build` makes on the transaction handle, in order. It returns each statement's result either way.
   - `run`: classifies unique violations through the dialect.
   - The read-only maintenance guard: a D1 statement proxy on D1, Drizzle's query logger on Postgres.
3. **SQL fragments** (`src/db/dialect.ts`), one implementation per dialect:

   | Fragment              | D1                      | Postgres                 |
   | --------------------- | ----------------------- | ------------------------ |
   | `jsonText`            | `json_extract`          | `->>`                    |
   | `someFieldEquals`     | `json_each`             | `json_array_elements`    |
   | `containsInsensitive` | `like … escape`         | `ilike`                  |
   | `withNullKeys`        | `json_set`              | `jsonb                   |     | `   |
   | `epochMs`             | the integer column      | `extract(epoch …)*1000`  |
   | `same`                | `is`                    | `is not distinct from`   |
   | `abortUnless`         | `json('reason')` raises | `'reason'::jsonb` raises |

   `isUniqueViolation` (SQLSTATE 23505), `isAbort` (22P02) and the Better Auth provider are here too.
4. **Better Auth**: `drizzleAdapter(requestDatabase(env), { provider: dialect.authProvider, schema })`.

## Schema: one source, generated, CI-checked

`bun run db:schema` (`scripts/pg-schema.ts`) introspects `schema.sqlite.ts` with `getTableConfig` and
writes `schema.pg.ts` and `schema.ts`:

| SQLite                           | Postgres                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `text`                           | `text`                                                                                                                          |
| `text({mode:"json"})`            | `json`: stored as written, so key order matches D1. `jsonb` sorts keys, which would reorder entry data and history field lists. |
| `integer`                        | `bigint` (mode number): Better Auth stores epoch ms in plain integers.                                                          |
| `integer({mode:"boolean"})`      | `boolean`                                                                                                                       |
| `integer({mode:"timestamp_ms"})` | `timestamp(3) with time zone`, mode date: millisecond precision, so cursors and `updatedAt` guards round-trip.                  |
| `default(unixepoch ms)`          | `defaultNow()`                                                                                                                  |

Primary keys, composite keys, unique and plain indexes, foreign keys with `onDelete`, `notNull`, literal
defaults and `$onUpdate(() => new Date())` are copied. Anything the generator can't map makes it fail
instead of guessing. CI runs `bun run db:schema:check`.

## Migrations: two folders

- `drizzle/` (D1): applied with `wrangler d1 migrations apply`.
- `drizzle-pg/` (Postgres): starts at one baseline, `0000_init`, generated from `schema.pg.ts`; the D1
  history and its backfills are not replayed. Applied with `bun run db:migrate:pg` (`DATABASE_URL`).

`bun run db:generate` writes both; CI fails if it would produce a new migration in either folder. Data
migrations are written per dialect by hand.

## D1-only features on Postgres

- **Batches vs transactions**: `atomic` gives version-control merges, media delete plus references,
  commits and workspace bootstrap the same all-or-nothing behaviour. The merge guard aborts with
  `abortUnless` on both dialects.
- **Sessions API and replicas vs Hyperdrive**: D1 keeps `d1SessionFor`, with replicas for public reads and
  bookmarks for the admin. On Postgres the primary gives read-your-writes, and the `DB` Hyperdrive config
  must have caching **disabled**. An optional `DB_CACHED` binding (caching on) serves exactly the requests
  D1 sends to the nearest replica: the public API, custom domains and media without a bookmark.
- **Time Travel vs backups**: use the provider's point-in-time recovery. `MAINTENANCE_READONLY` works on
  both.
- **JSON, booleans, timestamps**: services see objects, `boolean` and `Date` on both.

## X-Kladde-StorageRegion

D1 reports `meta.served_by_region`. Hyperdrive reports nothing, so Postgres instances report `DB_REGION`,
or `UNKNOWN` when it isn't set.

## Tests

- `bun run test` runs the suite on D1. `bun run test:pg` runs it on Postgres: `vitest.config.ts` builds a
  migrated template database, and `test/setup.ts` copies it per test file and binding.
- `bun run e2e:pg` runs Playwright against `wrangler.postgres.jsonc`.
- Raw SQL in tests goes through `test/db.ts`, which offers D1's API on both backends.
- Tests of D1-only behaviour skip on Postgres: sessions, result meta, and D1 migration backfills.

## Moving data: `bun run db:copy`

`scripts/db-copy.ts` copies between `d1`/`d1:<id>` (D1 API), `sqlite:<file>` and `postgres`/`postgres:<url>`:

- **Order:** tables go in foreign-key order, worked out from the SQLite schema, into an empty target that
  already has the schema.
- **Writes:** batched; one transaction on Postgres, ≤100 parameters per statement on D1.
- **Verification:** each table's row count and a SHA-256 over its rows in primary-key order, normalised:
  epoch ms, 0/1, re-serialised JSON.
- **Output:** never rows. Errors name the table and the database's error code.

`bun run test:copy` round-trips a seeded D1 file through Postgres and back in CI.

## Performance budget

Uncached public reads on Postgres through Hyperdrive must stay within the same order as D1 primary
reads. Measured on 2026-12-09 for LAS-441:

- **Setup:** Neon Postgres 18 in eu-central-1, a temporary Worker and Hyperdrive configs (since deleted).
- **Measurement:** 6 Globalping rounds on `/api/v1/w/<ws>/entries`. Handler ms come from `wrangler tail`.
- **D1 baselines:** D1 primary-only is from LAS-437, before replicas existed. D1 with replicas is production
  the same day.

Handler ms (median):

| From          | D1 primary only | D1 + replicas | Postgres uncached | Postgres cached (`DB_CACHED`) |
| ------------- | --------------- | ------------- | ----------------- | ----------------------------- |
| Copenhagen    | 180             | 35            | 116               | 12                            |
| Frankfurt     | 114             | 60            | 42                | 34                            |
| New York      | 323             | 99            | 431               | 13                            |
| San Francisco | 494             | 118           | 655               | 18                            |
| Singapore     | 679             | 142           | 720               | 721 (mostly misses)           |
| Sydney        | 986             | 27            | 1176              | 12                            |

- **Uncached:** within 1.0–1.35× of D1's primary, inside the budget. Each query costs a round trip to the
  database region, and there is one connection per request.
- **Cached:** Hyperdrive's cache answers repeat public reads at the edge in ~10–20 ms.
- **Prepared statements are required.** Drizzle only prepares statements named with `.prepare()`, and
  Hyperdrive neither caches unprepared statements nor saves their extra round trip. The Postgres client
  therefore forces `prepare: true` (`alwaysPrepared` in `src/services/db.ts`). Without it, nothing was
  cached and each query took two round trips.
