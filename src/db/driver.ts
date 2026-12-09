import { env } from "cloudflare:workers";

export type Driver = "d1" | "postgres";

/**
 * The instance's database: `DB_DRIVER=postgres` puts the `DB` binding on Hyperdrive in front of
 * PostgreSQL, anything else keeps it on D1. Fixed for the life of an isolate.
 */
export const driver: Driver = (env as { DB_DRIVER?: string }).DB_DRIVER === "postgres" ? "postgres" : "d1";
