import type { BatchItem, BatchResponse } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { drizzle as drizzlePostgres, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { Context, Effect, Layer, Schema } from "effect";
import postgres from "postgres";
import { dialect } from "../db/dialect";
import { driver } from "../db/driver";
import * as pgSchema from "../db/schema.pg";
import * as sqliteSchema from "../db/schema.sqlite";
import { isDurableWrite, ReadOnlyMode } from "./maintenance";
import { atRequestEnd, d1For, noteD1Meta, publicReadRequest, readOnlyRequest } from "./request-context";

type D1Client = D1Database | D1DatabaseSession;

const unwrapped = new WeakMap<D1PreparedStatement, D1PreparedStatement>();

/** A statement that reports the region its `all()` and `run()` results were served from (their meta). */
const observeStatement = (statement: D1PreparedStatement): D1PreparedStatement => {
  const observed = new Proxy(statement, {
    get(target, key) {
      if (key === "bind") return (...values: Array<unknown>) => observeStatement(target.bind(...values));
      if (key === "all" || key === "run") {
        return () =>
          target[key]().then((result) => {
            noteD1Meta(result.meta);
            return result;
          });
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  unwrapped.set(observed, statement);
  return observed;
};

/**
 * The request's D1 session (see `d1SessionFor`) with its result meta observed for X-Kladde-StorageRegion,
 * and durable writes refused during read-only maintenance.
 */
const observeRegion = (client: D1Client): D1Database =>
  new Proxy(client, {
    get(target, key) {
      if (key === "prepare") {
        return (query: string) => {
          if (readOnlyRequest() && isDurableWrite(query)) throw new ReadOnlyMode();
          return observeStatement(target.prepare(query));
        };
      }
      if (key === "batch") {
        return (statements: Array<D1PreparedStatement>) =>
          target.batch(statements.map((statement) => unwrapped.get(statement) ?? statement)).then((results) => {
            for (const result of results) noteD1Meta(result.meta);
            return results;
          });
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as D1Database;

/** A Drizzle database on D1, through the request's D1 session. */
export const createDb = (d1: D1Database) => drizzle(observeRegion(d1For(d1)), { schema: sqliteSchema });
/** Services are typed against the SQLite dialect; on Postgres the same calls run on the pg builder. */
export type Database = ReturnType<typeof createDb>;

/** The bindings the database comes from: `DB` is D1, or Hyperdrive when `DB_DRIVER=postgres`. */
export type DbEnv = Pick<Env, "DB"> & { readonly DB_CACHED?: Hyperdrive };

const idleClients = new Map<string, postgres.Sql>();

/**
 * Drizzle asks postgres.js for a prepared statement only for queries named with `.prepare()`. Hyperdrive
 * caches prepared statements only, and runs unprepared ones with an extra round trip to the database,
 * so every query is prepared.
 */
const alwaysPrepared = (client: postgres.Sql): postgres.Sql =>
  new Proxy(client, {
    get(target, key) {
      if (key === "unsafe") {
        return (query: string, params?: Array<unknown>, options?: postgres.UnsafeQueryOptions) =>
          target.unsafe(query, params as never, { ...options, prepare: true });
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

/**
 * One postgres.js client per connection string per request, ended when the request is done (Workers
 * can't share sockets across requests). Outside a request (tests calling the app directly) clients
 * are reused per isolate.
 */
const postgresClient = (connectionString: string) => {
  const scoped = atRequestEnd();
  const clients = scoped?.clients ?? idleClients;
  let client = clients.get(connectionString) as postgres.Sql | undefined;
  if (!client) {
    const created = postgres(connectionString, { max: 5, fetch_types: false });
    const prepared = alwaysPrepared(created);
    clients.set(connectionString, prepared);
    scoped?.cleanup(() => created.end({ timeout: 5 }));
    client = prepared;
  }
  return client;
};

/** Refuses durable writes during read-only maintenance: Drizzle logs each query before it runs. */
const maintenanceGuard = {
  logQuery: (query: string) => {
    if (readOnlyRequest() && isDurableWrite(query)) throw new ReadOnlyMode();
  },
};

/**
 * The instance's database. On Postgres, public reads use `DB_CACHED` (a Hyperdrive config with query
 * caching on) when it is bound; everything else uses `DB`, whose Hyperdrive config must have caching
 * off so the admin reads its own writes.
 */
export const databaseFor = (env: DbEnv): Database => {
  const scoped = atRequestEnd();
  const key = env.DB_CACHED && publicReadRequest() ? env.DB_CACHED : env.DB;
  const known = scoped?.databases.get(key) as Database | undefined;
  if (known) return known;
  const database = open(env);
  scoped?.databases.set(key, database);
  return database;
};

/**
 * The database for code built once per isolate, like Better Auth: every use resolves the current
 * request's database (its D1 session or its Postgres client), never the one of the request that built it.
 */
export const requestDatabase = (env: DbEnv): Database =>
  new Proxy({} as Database, {
    get(_, key) {
      const database = databaseFor(env);
      const value = Reflect.get(database, key, database);
      return typeof value === "function" ? value.bind(database) : value;
    },
    has: (_, key) => Reflect.has(databaseFor(env), key),
  });

const open = (env: DbEnv): Database => {
  if (driver !== "postgres") return createDb(env.DB);
  const hyperdrive = env.DB_CACHED && publicReadRequest() ? env.DB_CACHED : (env.DB as unknown as Hyperdrive);
  return drizzlePostgres(postgresClient(hyperdrive.connectionString), {
    schema: pgSchema,
    logger: maintenanceGuard,
  }) as unknown as Database;
};

type Statements = Readonly<[BatchItem<"sqlite">, ...Array<BatchItem<"sqlite">>]>;

/**
 * Runs statements as one atomic unit, in order, and returns each one's result: a D1 batch, or a
 * Postgres transaction. Either rolls back whole when a statement fails. The statements are built on
 * the handle `build` receives, which on Postgres is the transaction.
 */
export const atomic = <T extends Statements>(db: Database, build: (d: Database) => T): Promise<BatchResponse<T>> =>
  driver === "postgres"
    ? ((db as unknown as PostgresJsDatabase).transaction(async (tx) => {
        const results: Array<unknown> = [];
        for (const statement of build(tx as unknown as Database)) results.push(await statement);
        return results;
      }) as Promise<BatchResponse<T>>)
    : db.batch(build(db));

/** A unique constraint rejected a write. */
export class UniqueViolation extends Schema.TaggedError<UniqueViolation>()("UniqueViolation", {}) {}

export class Db extends Context.Service<
  Db,
  {
    /** Runs a query. Unique violations fail with UniqueViolation; any other database error is a defect. */
    readonly run: <A>(query: (db: Database) => Promise<A>) => Effect.Effect<A, UniqueViolation>;
    /** Runs statements atomically (see `atomic`), with the same error handling as `run`. */
    readonly atomic: <T extends Statements>(
      build: (d: Database) => T,
    ) => Effect.Effect<BatchResponse<T>, UniqueViolation>;
  }
>()("kladde/Db") {
  static readonly layer = (env: DbEnv) =>
    Layer.sync(Db, () => {
      const db = databaseFor(env);
      const run = <A>(query: (db: Database) => Promise<A>) =>
        Effect.tryPromise({ try: () => query(db), catch: (error) => error }).pipe(
          Effect.catch((error) =>
            dialect.isUniqueViolation(error) ? Effect.fail(new UniqueViolation()) : Effect.die(error),
          ),
        );
      return Db.of({
        run,
        atomic: (build) => run((d) => atomic(d, build)),
      });
    });
}
