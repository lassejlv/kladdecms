/**
 * Postgres for the test suite (KLADDE_TEST_DRIVER=postgres): a template database migrated from
 * drizzle-pg/, created once per run by vitest.config.ts; test/setup.ts copies it per binding and file.
 * Runs in Node, never in the Worker.
 */
import postgres from "postgres";
import { freshDatabase } from "../scripts/postgres-migrations";

export const template = "kladde_test_template";

/** Drops the previous run's databases and builds a fresh, migrated template. */
export const prepareTemplate = async (adminUrl: string) => {
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  const stale = await admin<{ datname: string }[]>`select datname from pg_database where datname like 'kt\\_%'`;
  await admin.end();
  await freshDatabase(adminUrl, template, [...stale.map((row) => row.datname), template]);
};
