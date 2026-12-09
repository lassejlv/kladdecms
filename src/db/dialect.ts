import { type AnyColumn, type SQL, sql } from "drizzle-orm";

/**
 * The SQL that differs between database dialects. Services build every other query with Drizzle's
 * dialect-neutral builder; the few hand-written fragments go through here.
 */
export interface Dialect {
  /** The Better Auth Drizzle adapter's provider for this dialect. */
  readonly authProvider: "sqlite" | "pg";
  /** A top-level key of a JSON object column, as text. */
  readonly jsonText: (column: AnyColumn, key: string) => SQL;
  /** A case-insensitive substring match; `%`, `_` and `\` in the term match literally. */
  readonly containsInsensitive: (column: AnyColumn, term: string) => SQL;
  /** Whether a field of `type` in the collection's `fields` holds `value` in the entry's `data`. */
  readonly someFieldEquals: (fields: AnyColumn, data: AnyColumn, type: string, value: string) => SQL;
  /** The JSON object column with each key set to null. */
  readonly withNullKeys: (column: AnyColumn, keys: ReadonlyArray<string>) => SQL;
  /** A timestamp column as epoch milliseconds, the form `Date.getTime()` compares against. */
  readonly epochMs: (column: AnyColumn) => SQL;
  /** Null-safe equality. */
  readonly same: (left: SQL, right: unknown) => SQL;
  /** A select expression that raises, rolling the atomic unit back, unless `condition` holds. */
  readonly abortUnless: (condition: SQL, reason: string) => SQL;
  /** Whether a driver error (or one in its cause chain) is a unique constraint violation. */
  readonly isUniqueViolation: (error: unknown) => boolean;
}

const someCause = (error: unknown, test: (cause: Error) => boolean) => {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (test(cause)) return true;
  }
  return false;
};

/** SQLite, as D1 runs it: JSON is text read with the JSON1 functions, timestamps are epoch milliseconds. */
export const sqliteDialect: Dialect = {
  authProvider: "sqlite",
  jsonText: (column, key) => sql`json_extract(${column}, ${`$.${key}`})`,
  containsInsensitive: (column, term) => sql`${column} like ${`%${term.replace(/[\\%_]/g, "\\$&")}%`} escape '\\'`,
  someFieldEquals: (fields, data, type, value) =>
    sql`exists (select 1 from json_each(${fields}) as f where json_extract(f.value, '$.type') = ${type} and json_extract(${data}, '$.' || json_extract(f.value, '$.name')) = ${value})`,
  withNullKeys: (column, keys) =>
    sql`json_set(${column}, ${sql.join(
      keys.map((key) => sql`${`$.${key}`}, json('null')`),
      sql`, `,
    )})`,
  epochMs: (column) => sql`${column}`,
  same: (left, right) => sql`${left} is ${right}`,
  abortUnless: (condition, reason) => sql`json(case when ${condition} then '1' else ${reason} end)`,
  isUniqueViolation: (error) => someCause(error, (cause) => cause.message.includes("UNIQUE constraint failed")),
};

export const dialect: Dialect = sqliteDialect;
