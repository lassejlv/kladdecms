import { drizzle } from "drizzle-orm/d1";
import { Context, Effect, Layer, Schema } from "effect";
import * as schema from "../db/schema";

export const createDb = (d1: D1Database) => drizzle(d1, { schema });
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
