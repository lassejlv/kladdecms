import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";

/** The statements of drizzle-pg/, in order. */
export const migrationStatements = () =>
  readdirSync("./drizzle-pg")
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .flatMap((file) => readFileSync(`./drizzle-pg/${file}`, "utf8").split("--> statement-breakpoint"))
    .map((statement) => statement.trim())
    .filter(Boolean);

/** Drops and recreates a database on the server at `adminUrl`, then migrates it. Returns its URL. */
export const freshDatabase = async (adminUrl: string, name: string, drop: ReadonlyArray<string> = [name]) => {
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    for (const database of drop) await admin.unsafe(`drop database if exists "${database}" with (force)`);
    await admin.unsafe(`create database "${name}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const db = postgres(url.toString(), { max: 1, onnotice: () => {} });
  try {
    for (const statement of migrationStatements()) await db.unsafe(statement);
  } finally {
    await db.end();
  }
  return url.toString();
};

if (process.argv[1]?.endsWith("postgres-migrations.ts")) {
  const [
    adminUrl = process.env.TEST_POSTGRES_URL ?? "postgres://kladde:kladde@localhost:5432/kladde",
    name = "kladde_e2e",
  ] = process.argv.slice(2);
  await freshDatabase(adminUrl, name);
  console.log(`Created and migrated ${name}.`);
}
