/**
 * Postgres for the test suite (KLADDE_TEST_DRIVER=postgres): a template database migrated from
 * drizzle-pg/, created once per run by vitest.config.ts. Runs in Node, never in the Worker.
 */
import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";

export const template = "kladde_test_template";

const statements = () =>
  readdirSync("./drizzle-pg")
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .flatMap((file) => readFileSync(`./drizzle-pg/${file}`, "utf8").split("--> statement-breakpoint"))
    .map((statement) => statement.trim())
    .filter(Boolean);

/** Drops the previous run's databases and builds a fresh, migrated template. */
export const prepareTemplate = async (adminUrl: string) => {
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    const stale = await admin<
      { datname: string }[]
    >`select datname from pg_database where datname like 'kt\\_%' or datname = ${template}`;
    for (const { datname } of stale) await admin.unsafe(`drop database if exists "${datname}" with (force)`);
    await admin.unsafe(`create database "${template}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${template}`;
  const db = postgres(url.toString(), { max: 1, onnotice: () => {} });
  try {
    for (const statement of statements()) await db.unsafe(statement);
  } finally {
    await db.end();
  }
};
