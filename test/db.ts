import { env } from "cloudflare:test";
import postgres from "postgres";

type Row = Record<string, unknown>;

const clients = new Map<string, postgres.Sql>();
const clientFor = (connectionString: string) => {
  let client = clients.get(connectionString);
  if (!client) {
    client = postgres(connectionString, {
      max: 1,
      fetch_types: false,
      onnotice: () => {},
      types: { bigint: { to: 20, from: [20], serialize: String, parse: Number } },
    });
    clients.set(connectionString, client);
  }
  return client;
};

/** Values as D1 returns them: booleans as 0/1, timestamps as epoch ms, JSON as text. */
const asD1 = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === "boolean"
        ? Number(value)
        : value instanceof Date
          ? value.getTime()
          : value !== null && typeof value === "object"
            ? JSON.stringify(value)
            : value,
    ]),
  );

const statement = (client: postgres.Sql, query: string, params: Array<unknown> = []) => {
  let index = 0;
  const text = query.replace(/\?/g, () => `$${++index}`);
  const execute = async () => (await client.unsafe(text, params as Array<postgres.ParameterOrJSON<never>>)).map(asD1);
  return {
    bind: (...values: Array<unknown>) => statement(client, query, values),
    first: async <T = Row>(column?: string) => {
      const [row] = await execute();
      return (row === undefined ? null : column ? row[column] : row) as T | null;
    },
    all: async <T = Row>() => ({ results: (await execute()) as Array<T>, success: true, meta: {} }),
    run: async () => ({ results: await execute(), success: true, meta: {} }),
  };
};

/**
 * A test's direct handle on a database binding, with D1's prepare/bind/first/all/run on either backend,
 * so assertions on stored rows read the same on D1 and Postgres. Only portable SQL goes through it.
 */
export const raw = (binding: D1Database): D1Database =>
  env.DB_DRIVER === "postgres"
    ? ({
        prepare: (query: string) => statement(clientFor((binding as unknown as Hyperdrive).connectionString), query),
      } as unknown as D1Database)
    : binding;

export const onPostgres = env.DB_DRIVER === "postgres";
