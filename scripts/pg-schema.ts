/**
 * Generates src/db/schema.pg.ts from the SQLite schema (src/db/schema.sqlite.ts, the source of truth),
 * and src/db/schema.ts, which picks one of the two for the instance.
 * `bun scripts/pg-schema.ts` writes it; `--check` fails when the committed file is stale.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { getTableColumns, is, SQL } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import * as sqlite from "../src/db/schema.sqlite";

const target = new URL("../src/db/schema.pg.ts", import.meta.url);
const tables = Object.entries(sqlite).filter((entry): entry is [string, SQLiteTable] => is(entry[1], SQLiteTable));
const exportOf = new Map(tables.map(([name, table]) => [table, name]));
const keyOf = (table: SQLiteTable, columnName: string) => {
  const found = Object.entries(getTableColumns(table)).find(([, column]) => column.name === columnName);
  if (!found) throw new Error(`No column ${columnName} on ${getTableConfig(table).name}`);
  return found[0];
};
const nowDefault = "(cast(unixepoch('subsecond') * 1000 as integer))";
const imports = new Set(["pgTable"]);
const use = (name: string) => {
  imports.add(name);
  return name;
};

const columnCode = (table: SQLiteTable, key: string, column: ReturnType<typeof getTableColumns>[string]) => {
  const config = getTableConfig(table);
  const name = JSON.stringify(column.name);
  let code: string;
  switch (column.columnType) {
    case "SQLiteText":
      code = `${use("text")}(${name})`;
      break;
    case "SQLiteTextJson":
      code = `${use("json")}(${name})`;
      break;
    case "SQLiteBoolean":
      code = `${use("boolean")}(${name})`;
      break;
    case "SQLiteTimestamp":
      if ((column as unknown as { mode: string }).mode !== "timestamp_ms")
        throw new Error(`${config.name}.${column.name}: only timestamp_ms`);
      code = `${use("timestamp")}(${name}, { withTimezone: true, precision: 3, mode: "date" })`;
      break;
    case "SQLiteInteger":
      code = `${use("bigint")}(${name}, { mode: "number" })`;
      break;
    default:
      throw new Error(`${config.name}.${column.name}: no Postgres mapping for ${column.columnType}`);
  }
  if (column.primary) code += ".primaryKey()";
  if (column.notNull && !column.primary) code += ".notNull()";
  if (column.isUnique) code += ".unique()";
  if (column.hasDefault && column.default !== undefined) {
    if (is(column.default, SQL)) {
      const text = column.default.queryChunks
        .map((chunk) => (chunk as { value?: string[] }).value?.join("") ?? "")
        .join("");
      if (text !== nowDefault) throw new Error(`${config.name}.${column.name}: unknown SQL default ${text}`);
      code += ".defaultNow()";
    } else {
      code += `.default(${JSON.stringify(column.default)})`;
    }
  }
  if (column.onUpdateFn) {
    const source = column.onUpdateFn
      .toString()
      .replace(/\s+/g, " ")
      .replace(/\/\* @__PURE__ \*\/ /g, "");
    if (!["() => new Date()", "() => new Date"].includes(source))
      throw new Error(`${config.name}.${column.name}: unknown $onUpdate ${source}`);
    code += ".$onUpdate(() => new Date())";
  }
  if (column.defaultFn) throw new Error(`${config.name}.${column.name}: $defaultFn has no generated form`);
  const fk = config.foreignKeys.find((candidate) => {
    const reference = candidate.reference();
    return reference.columns.length === 1 && reference.columns[0]?.name === column.name;
  });
  if (fk) {
    const reference = fk.reference();
    const foreign = reference.foreignTable as SQLiteTable;
    const foreignColumn = reference.foreignColumns[0];
    if (!foreignColumn) throw new Error(`${config.name}.${column.name}: empty foreign key`);
    const options = [
      fk.onDelete && fk.onDelete !== "no action" ? `onDelete: ${JSON.stringify(fk.onDelete)}` : "",
      fk.onUpdate && fk.onUpdate !== "no action" ? `onUpdate: ${JSON.stringify(fk.onUpdate)}` : "",
    ].filter(Boolean);
    code += `.references(() => ${exportOf.get(foreign)}.${keyOf(foreign, foreignColumn.name)}${options.length ? `, { ${options.join(", ")} }` : ""})`;
  }
  return `    ${key}: ${code},`;
};

const tableCode = ([exportName, table]: [string, SQLiteTable]) => {
  const config = getTableConfig(table);
  if (config.foreignKeys.some((fk) => fk.reference().columns.length !== 1))
    throw new Error(`${config.name}: composite foreign keys`);
  if (config.checks.length > 0 || config.uniqueConstraints.length > 0)
    throw new Error(`${config.name}: checks and table-level unique constraints have no mapping yet`);
  const columns = Object.entries(getTableColumns(table)).map(([key, column]) => columnCode(table, key, column));
  const extras = [
    ...config.primaryKeys.map(
      (pk) =>
        `${use("primaryKey")}({ columns: [${pk.columns.map((column) => `t.${keyOf(table, column.name)}`).join(", ")}] })`,
    ),
    ...config.indexes.map((index) => {
      const { name, columns, unique, where } = index.config;
      if (where) throw new Error(`${config.name}.${name}: partial indexes have no mapping yet`);
      const on = columns.map((column) => `t.${keyOf(table, (column as { name: string }).name)}`).join(", ");
      return `${use(unique ? "uniqueIndex" : "index")}(${JSON.stringify(name)}).on(${on})`;
    }),
  ];
  const body = `{\n${columns.join("\n")}\n  }`;
  return `export const ${exportName} = pgTable(\n  ${JSON.stringify(config.name)},\n  ${body}${extras.length ? `,\n  (t) => [\n${extras.map((extra) => `    ${extra},`).join("\n")}\n  ]` : ""},\n);\n`;
};

const body = tables.map(tableCode).join("\n");
const output = `// Generated by scripts/pg-schema.ts from schema.sqlite.ts. Do not edit; run \`bun run db:schema\`.
import { ${[...imports].sort().join(", ")} } from "drizzle-orm/pg-core";

${body}`;

const types = [
  ...readFileSync(new URL("../src/db/schema.sqlite.ts", import.meta.url), "utf8").matchAll(
    /^export (?:type|interface) (\w+)/gm,
  ),
].map((match) => match[1]);
const selector = `// Generated by scripts/pg-schema.ts. Do not edit; run \`bun run db:schema\`.
/**
 * The tables services import, for the instance's database (see ./driver.ts): the SQLite tables, which
 * are the source of truth, or the Postgres tables generated from them. Both have the same names and
 * column keys, and services are typed against the SQLite ones.
 */
import { driver } from "./driver";
import * as pg from "./schema.pg";
import * as sqlite from "./schema.sqlite";

export type { ${types.join(", ")} } from "./schema.sqlite";

const tables = (driver === "postgres" ? pg : sqlite) as unknown as typeof sqlite;

export const { ${tables.map(([name]) => name).join(", ")} } = tables;
`;
const selectorTarget = new URL("../src/db/schema.ts", import.meta.url);

if (process.argv.includes("--check")) {
  const current = (() => {
    try {
      return readFileSync(target, "utf8");
    } catch {
      return "";
    }
  })();
  const format = (path: string, source: string) =>
    Bun.spawnSync(["bunx", "biome", "format", `--stdin-file-path=${path}`], {
      stdin: new TextEncoder().encode(source),
    }).stdout.toString();
  const stale = [
    format("src/db/schema.pg.ts", output) !== current ? "src/db/schema.pg.ts" : "",
    format("src/db/schema.ts", selector) !== readFileSync(selectorTarget, "utf8") ? "src/db/schema.ts" : "",
  ].filter(Boolean);
  if (stale.length > 0) {
    console.error(`${stale.join(" and ")} stale: run \`bun run db:schema\` and commit.`);
    process.exit(1);
  }
  console.log("src/db/schema.pg.ts and src/db/schema.ts are up to date.");
} else {
  writeFileSync(target, output);
  writeFileSync(selectorTarget, selector);
  Bun.spawnSync(["bunx", "biome", "format", "--write", "src/db/schema.pg.ts", "src/db/schema.ts"]);
  console.log(`Wrote src/db/schema.pg.ts and src/db/schema.ts (${tables.length} tables).`);
}
