import { drizzle } from "drizzle-orm/d1";
import { Context, Effect, Layer, Schema } from "effect";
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

/** A unique constraint rejected a write. */
export class UniqueViolation extends Schema.TaggedError<UniqueViolation>()("UniqueViolation", {}) {}

const isUniqueViolation = (error: unknown): boolean => {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause.message.includes("UNIQUE constraint failed")) return true;
  }
  return false;
};

export class Db extends Context.Service<
  Db,
  {
    /** Runs a query. Unique violations fail with UniqueViolation; any other database error is a defect. */
    readonly run: <A>(query: (db: Database) => Promise<A>) => Effect.Effect<A, UniqueViolation>;
  }
>()("kladde/Db") {
  static readonly layer = (d1: D1Database) =>
    Layer.sync(Db, () => {
      const db = createDb(d1);
      return Db.of({
        run: (query) =>
          Effect.tryPromise({ try: () => query(db), catch: (error) => error }).pipe(
            Effect.catch((error) =>
              isUniqueViolation(error) ? Effect.fail(new UniqueViolation()) : Effect.die(error),
            ),
          ),
      });
    });
}
