/** Read-only maintenance: the `MAINTENANCE_READONLY` Worker secret set to "true" freezes every write. */
export const isReadOnly = (env: Pick<Env, "MAINTENANCE_READONLY">) => env.MAINTENANCE_READONLY === "true";

export const readOnlyMessage =
  "kladdecms is read-only for a few minutes of maintenance. Reading works; saving is back shortly.";

/** Seconds a client should wait before retrying a refused write. */
export const readOnlyRetryAfter = "120";

/** Tables whose writes may be dropped: session expiry refreshes and auth rate-limit counters. */
const ephemeralTables = new Set(["session", "rate_limit"]);

/** Whether a statement changes durable data. Writes to `ephemeralTables` pass, so signed-in reads keep working. */
export const isDurableWrite = (sql: string) => {
  const statement =
    /^\s*(?:insert(?:\s+or\s+\w+)?\s+into|replace\s+into|update(?:\s+or\s+\w+)?|delete\s+from)\s+[`"]?(\w+)/i.exec(sql);
  if (statement) return !ephemeralTables.has(statement[1]?.toLowerCase() ?? "");
  return /^\s*(?:create|drop|alter)\b/i.test(sql);
};

/** Thrown by the D1 guard when a durable write reaches the database during maintenance. */
export class ReadOnlyMode extends Error {
  override readonly name = "ReadOnlyMode";
  constructor() {
    super(readOnlyMessage);
  }
}

export const isReadOnlyError = (error: unknown): boolean => {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause.name === "ReadOnlyMode") return true;
  }
  return false;
};
