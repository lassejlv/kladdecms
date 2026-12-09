import { defineConfig } from "drizzle-kit";

/** Postgres migrations, generated from src/db/schema.pg.ts (itself generated from the SQLite schema). */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.pg.ts",
  out: "./drizzle-pg",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
