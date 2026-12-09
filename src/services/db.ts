import type { BatchItem, BatchResponse } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import { Context, Effect, Layer, Schema } from "effect";
import { dialect } from "../db/dialect";
import * as schema from "../db/schema";
import { isDurableWrite, ReadOnlyMode } from "./maintenance";
import { d1For, noteD1Meta, probeD1Region, readOnlyRequest } from "./request-context";

type D1Client = D1Database | D1DatabaseSession;

const unwrapped = new WeakMap<D1PreparedStatement, D1PreparedStatement>();

/**
 * A statement that reports the region its results were served from: `all()` and `run()` carry it in
 * their meta; `raw()` (drizzle's typed selects) carries none, so it starts the request's region probe.
 */
const observeStatement = (statement: D1PreparedStatement, client: D1Client): D1PreparedStatement => {
  const observed = new Proxy(statement, {
    get(target, key) {
      if (key === "bind") return (...values: Array<unknown>) => observeStatement(target.bind(...values), client);
      if (key === "all" || key === "run") {
        return () =>
          target[key]().then((result) => {
            noteD1Meta(result.meta);
            return result;
          });
      }
      if (key === "raw") {
        return (options?: { columnNames?: false }) => {
          probeD1Region(client);
          return target.raw(options);
        };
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
          return observeStatement(target.prepare(query), target);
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

export const createDb = (d1: D1Database) => drizzle(observeRegion(d1For(d1)), { schema });
export type Database = ReturnType<typeof createDb>;

type Statements = Readonly<[BatchItem<"sqlite">, ...Array<BatchItem<"sqlite">>]>;

/**
 * Runs statements as one atomic unit, in order, and returns each one's result: a D1 batch (rolled back
 * whole when any statement fails). The statements are built from the handle `build` receives, so a
 * dialect that needs a transaction handle can pass one.
 */
export const atomic = <T extends Statements>(db: Database, build: (d: Database) => T): Promise<BatchResponse<T>> =>
  db.batch(build(db));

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
  static readonly layer = (d1: D1Database) =>
    Layer.sync(Db, () => {
      const db = createDb(d1);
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
