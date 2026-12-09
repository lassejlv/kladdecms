/**
 * Copies every kladdecms table between databases and verifies the copy:
 *
 *   bun run db:copy --from d1 --to postgres
 *   bun run db:copy --from postgres --to d1:<database_id>
 *   bun run db:copy --from sqlite:.wrangler/state/v3/d1/…/<hash>.sqlite --to postgres:postgres://…
 *   bun run db:copy --from d1 --to postgres --verify-only
 *
 * Endpoints:
 * - `d1`: the D1 DB binding's database_id in wrangler.dev.jsonc. `d1:<id>` names one. Both go through the D1 API
 *   (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID).
 * - `sqlite:<file>`: a local D1 or SQLite file.
 * - `postgres`: DATABASE_URL. `postgres:<url>` names one.
 *
 * The target must already have the schema (D1 migrations or `bun run db:migrate:pg`) and empty tables.
 * Tables are copied parents first. Then each table's row count and a SHA-256 over its rows, normalised
 * (timestamps as epoch ms, booleans as 0/1, JSON re-serialised), are compared on both sides. Rows are
 * never printed: errors name the table and the database's error code only.
 */
import { Database as SQLite } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { getTableColumns, is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import postgres from "postgres";
import * as schema from "../src/db/schema.sqlite";

type Value = string | number | null;
type Row = Array<Value>;
type Kind = "text" | "integer" | "boolean" | "timestamp" | "json";
interface Table {
  readonly name: string;
  readonly columns: ReadonlyArray<{ readonly name: string; readonly kind: Kind }>;
  readonly key: ReadonlyArray<string>;
  readonly parents: ReadonlyArray<string>;
}

/** The kladdecms tables from the SQLite schema, parents before children. */
export const tables = (): Array<Table> => {
  const all = Object.values(schema)
    .filter((value): value is SQLiteTable => is(value, SQLiteTable))
    .map((table): Table => {
      const config = getTableConfig(table);
      const columns = Object.values(getTableColumns(table)).map((column) => ({
        name: column.name,
        kind:
          (
            {
              SQLiteTextJson: "json",
              SQLiteBoolean: "boolean",
              SQLiteTimestamp: "timestamp",
              SQLiteInteger: "integer",
            } as const
          )[column.columnType as "SQLiteTextJson"] ?? ("text" as const),
      }));
      const primary = Object.values(getTableColumns(table))
        .filter((column) => column.primary)
        .map((column) => column.name);
      const key = primary.length > 0 ? primary : (config.primaryKeys[0]?.columns.map((column) => column.name) ?? []);
      if (key.length === 0) throw new Error(`${config.name} has no primary key to order by`);
      const parents = config.foreignKeys
        .map((fk) => getTableConfig(fk.reference().foreignTable as SQLiteTable).name)
        .filter((parent) => parent !== config.name);
      return { name: config.name, columns, key, parents };
    });
  const byName = new Map(all.map((table) => [table.name, table]));
  const ordered: Array<Table> = [];
  const visit = (table: Table, path: ReadonlyArray<string> = []) => {
    if (ordered.includes(table)) return;
    if (path.includes(table.name)) throw new Error(`Foreign key cycle at ${table.name}`);
    for (const parent of table.parents) {
      const found = byName.get(parent);
      if (found) visit(found, [...path, table.name]);
    }
    ordered.push(table);
  };
  for (const table of [...all].sort((a, b) => a.name.localeCompare(b.name))) visit(table);
  return ordered;
};

/** Canonical JSON text: parsed and re-serialised, so whitespace never differs between databases. */
const canonicalJson = (value: unknown) =>
  value === null || value === undefined ? null : JSON.stringify(typeof value === "string" ? JSON.parse(value) : value);

/** A value as the canonical form both sides are compared in, which is also D1's storage form. */
const canonical = (kind: Kind, value: unknown): Value => {
  if (value === null || value === undefined) return null;
  switch (kind) {
    case "timestamp":
      return value instanceof Date ? value.getTime() : Number(value);
    case "boolean":
      return value === true || value === 1 || value === "1" || value === "t" ? 1 : 0;
    case "integer":
      return Number(value);
    case "json":
      return canonicalJson(value);
    default:
      return String(value);
  }
};

interface Endpoint {
  readonly label: string;
  readonly existing: () => Promise<Set<string>>;
  readonly count: (table: Table) => Promise<number>;
  /** Rows in primary-key order, canonical. */
  readonly read: (table: Table, offset: number, limit: number) => Promise<Array<Row>>;
  readonly write: (table: Table, rows: ReadonlyArray<Row>) => Promise<void>;
  readonly close: () => Promise<void>;
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const selectSql = (table: Table) =>
  `select ${table.columns.map((column) => quote(column.name)).join(", ")} from ${quote(table.name)} order by ${table.key.map(quote).join(", ")}`;
const toRow = (table: Table, record: Record<string, unknown>): Row =>
  table.columns.map((column) => canonical(column.kind, record[column.name]));

/** SQLite statements for D1 and local files: the canonical form is SQLite's own. */
const sqliteInsert = (table: Table, count: number) =>
  `insert into ${quote(table.name)} (${table.columns.map((column) => quote(column.name)).join(", ")}) values ${Array.from(
    { length: count },
    () => `(${table.columns.map(() => "?").join(", ")})`,
  ).join(", ")}`;

const sqliteFile = (path: string): Endpoint => {
  const db = new SQLite(path);
  db.exec("pragma foreign_keys = on");
  return {
    label: `sqlite:${path}`,
    existing: async () =>
      new Set(
        db
          .query<{ name: string }, []>("select name from sqlite_master where type = 'table'")
          .all()
          .map((row) => row.name),
      ),
    count: async (table) => db.query<{ n: number }, []>(`select count(*) as n from ${quote(table.name)}`).get()?.n ?? 0,
    read: async (table, offset, limit) =>
      db
        .query<Record<string, unknown>, [number, number]>(`${selectSql(table)} limit ? offset ?`)
        .all(limit, offset)
        .map((record) => toRow(table, record)),
    write: async (table, rows) => {
      const perStatement = Math.max(1, Math.floor(900 / table.columns.length));
      db.transaction(() => {
        for (let start = 0; start < rows.length; start += perStatement) {
          const chunk = rows.slice(start, start + perStatement);
          db.query(sqliteInsert(table, chunk.length)).run(...(chunk.flat() as Array<string | number | null>));
        }
      })();
    },
    close: async () => db.close(),
  };
};

const d1Api = (databaseId: string): Endpoint => {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) throw new Error("d1 needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID");
  /** One statement through the D1 API. Reads retry; a write that fails mid-flight may have landed, so it doesn't. */
  const query = async (
    sql: string,
    params: ReadonlyArray<Value> = [],
    { retry = false } = {},
  ): Promise<Array<Record<string, unknown>>> => {
    let response: Response;
    try {
      response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${databaseId}/query`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ sql, params }),
          signal: AbortSignal.timeout(30_000),
        },
      );
    } catch (error) {
      if (retry) return query(sql, params);
      throw new Error(`D1 API request failed (${(error as Error).name})`);
    }
    if (response.status >= 500 && retry) return query(sql, params);
    const body = (await response.json()) as {
      success: boolean;
      errors?: Array<{ code: number }>;
      result?: Array<{ results: Array<Record<string, unknown>> }>;
    };
    if (!body.success)
      throw new Error(`D1 API error ${body.errors?.map((error) => error.code).join(",") ?? response.status}`);
    return body.result?.at(-1)?.results ?? [];
  };
  return {
    label: `d1:${databaseId}`,
    existing: async () =>
      new Set(
        (await query("select name from sqlite_master where type = 'table'", [], { retry: true })).map((row) =>
          String(row.name),
        ),
      ),
    count: async (table) =>
      Number((await query(`select count(*) as n from ${quote(table.name)}`, [], { retry: true }))[0]?.n ?? 0),
    read: async (table, offset, limit) =>
      (await query(`${selectSql(table)} limit ? offset ?`, [limit, offset], { retry: true })).map((record) =>
        toRow(table, record),
      ),
    // D1 binds at most 100 parameters per statement, and the API has no multi-request transaction:
    // a failed copy leaves the target partly filled, which the empty-target check refuses next time.
    write: async (table, rows) => {
      const perStatement = Math.max(1, Math.floor(100 / table.columns.length));
      for (let start = 0; start < rows.length; start += perStatement) {
        const chunk = rows.slice(start, start + perStatement);
        await query(sqliteInsert(table, chunk.length), chunk.flat());
      }
    },
    close: async () => {},
  };
};

const postgresEndpoint = (url: string): Endpoint => {
  const sql = postgres(url, {
    max: 1,
    onnotice: () => {},
    types: { bigint: { to: 20, from: [20], serialize: String, parse: Number } },
  });
  /** A canonical value as Postgres takes it. */
  const toDriver = (kind: Kind, value: Value) =>
    value === null ? null : kind === "timestamp" ? new Date(Number(value)) : kind === "boolean" ? value === 1 : value;
  return {
    label: "postgres",
    existing: async () =>
      new Set(
        (
          await sql<
            { table_name: string }[]
          >`select table_name from information_schema.tables where table_schema = current_schema()`
        ).map((row) => row.table_name),
      ),
    count: async (table) =>
      Number((await sql.unsafe(`select count(*)::bigint as n from ${quote(table.name)}`))[0]?.n ?? 0),
    read: async (table, offset, limit) =>
      (await sql.unsafe(`${selectSql(table)} limit $1 offset $2`, [limit, offset])).map((record) =>
        toRow(table, record as Record<string, unknown>),
      ),
    write: async (table, rows) => {
      const perStatement = Math.max(1, Math.floor(30000 / table.columns.length));
      await sql.begin(async (tx) => {
        for (let start = 0; start < rows.length; start += perStatement) {
          const chunk = rows.slice(start, start + perStatement);
          let index = 0;
          const values = chunk
            .map(
              () =>
                `(${table.columns.map((column) => `$${++index}${column.kind === "json" ? "::json" : ""}`).join(", ")})`,
            )
            .join(", ");
          const params = chunk.flatMap((row) =>
            row.map((value, i) => toDriver(table.columns[i]?.kind ?? "text", value)),
          );
          await tx.unsafe(
            `insert into ${quote(table.name)} (${table.columns.map((column) => quote(column.name)).join(", ")}) values ${values}`,
            params as never,
          );
        }
      });
    },
    close: async () => {
      await sql.end();
    },
  };
};

/** The D1 DB binding's database_id in wrangler.dev.jsonc (production's wrangler.jsonc is on Postgres). */
const wranglerDatabaseId = () => {
  const config = readFileSync("wrangler.dev.jsonc", "utf8");
  const binding =
    /"binding":\s*"DB"[^}]*?"database_id":\s*"([0-9a-f-]{36})"|"database_id":\s*"([0-9a-f-]{36})"[^}]*?"binding":\s*"DB"/s.exec(
      config,
    );
  const id = binding?.[1] ?? binding?.[2];
  if (!id) throw new Error("No DB binding with a database_id in wrangler.dev.jsonc");
  return id;
};

export const endpoint = (spec: string): Endpoint => {
  if (spec === "d1") return d1Api(wranglerDatabaseId());
  if (spec.startsWith("d1:")) return d1Api(spec.slice(3));
  if (spec.startsWith("sqlite:")) return sqliteFile(spec.slice(7));
  if (spec === "postgres") {
    if (!process.env.DATABASE_URL) throw new Error("postgres needs DATABASE_URL");
    return postgresEndpoint(process.env.DATABASE_URL);
  }
  if (spec.startsWith("postgres:")) return postgresEndpoint(spec.slice(9));
  throw new Error(`Unknown endpoint ${spec.split(":")[0]}: use d1, d1:<id>, sqlite:<file>, postgres or postgres:<url>`);
};

const page = 500;

/** Count and SHA-256 of a table's canonical rows, in primary-key order. */
const fingerprint = async (side: Endpoint, table: Table) => {
  const hash = new Bun.CryptoHasher("sha256");
  let count = 0;
  for (let offset = 0; ; offset += page) {
    const rows = await side.read(table, offset, page);
    for (const row of rows) hash.update(`${JSON.stringify(row)}\n`);
    count += rows.length;
    if (rows.length < page) break;
  }
  return { count, sha: hash.digest("hex").slice(0, 16) };
};

export interface Report {
  readonly table: string;
  readonly source: number;
  readonly target: number;
  readonly match: boolean;
}

/** Copies every table from `from` into `to` (unless verifyOnly), then compares both sides. */
export const copy = async (from: Endpoint, to: Endpoint, { verifyOnly = false } = {}): Promise<Array<Report>> => {
  const order = tables();
  for (const [side, label] of [
    [from, "source"],
    [to, "target"],
  ] as const) {
    const existing = await side.existing();
    const missing = order.filter((table) => !existing.has(table.name)).map((table) => table.name);
    if (missing.length > 0) throw new Error(`The ${label} has no ${missing.join(", ")}: apply the migrations first`);
  }
  if (!verifyOnly) {
    const filled: Array<string> = [];
    for (const table of order) if ((await to.count(table)) > 0) filled.push(table.name);
    if (filled.length > 0)
      throw new Error(`The target is not empty (${filled.join(", ")}); copy only into a fresh database`);
    for (const table of order) {
      const total = await from.count(table);
      if (total > 0) console.error(`copying ${table.name} (${total} rows)`);
      for (let offset = 0; ; offset += page) {
        const rows = await from.read(table, offset, page);
        try {
          await to.write(table, rows);
        } catch (error) {
          const code = (error as { code?: string }).code ?? "write failed";
          throw new Error(`Copying ${table.name} failed (${code})`);
        }
        if (rows.length < page) break;
      }
    }
  }
  const report: Array<Report> = [];
  for (const table of order) {
    const [source, target] = await Promise.all([fingerprint(from, table), fingerprint(to, table)]);
    report.push({
      table: table.name,
      source: source.count,
      target: target.count,
      match: source.count === target.count && source.sha === target.sha,
    });
  }
  return report;
};

if (import.meta.path === Bun.main) {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const fromSpec = option("from");
  const toSpec = option("to");
  if (!fromSpec || !toSpec) {
    console.error(
      "Usage: bun run db:copy --from <d1|d1:<id>|sqlite:<file>|postgres|postgres:<url>> --to <…> [--verify-only]",
    );
    process.exit(2);
  }
  const from = endpoint(fromSpec);
  const to = endpoint(toSpec);
  try {
    const report = await copy(from, to, { verifyOnly: args.includes("--verify-only") });
    for (const row of report)
      console.log(`${row.match ? "ok      " : "MISMATCH"} ${row.table.padEnd(24)} ${row.source} → ${row.target}`);
    const bad = report.filter((row) => !row.match);
    console.log(
      bad.length === 0 ? `Verified ${report.length} tables: counts and SHA-256 match.` : `${bad.length} tables differ.`,
    );
    process.exitCode = bad.length === 0 ? 0 : 1;
  } catch (error) {
    console.error(String((error as Error).message).replace(/postgres(ql)?:\/\/\S+/g, "[url]"));
    process.exitCode = 1;
  } finally {
    await Promise.all([from.close(), to.close()]);
  }
}
