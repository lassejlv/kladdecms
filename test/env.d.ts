import type { D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      /** Set when the suite runs on Postgres (KLADDE_TEST_DRIVER=postgres). */
      DB_DRIVER?: string;
      D1_REGION?: string;
      R2_REGION?: string;
      REQUEST_COUNTER: DurableObjectNamespace<import("../src/services/request-limits").RequestCounter>;
      DB_REGION?: string;
      TEST_POSTGRES_URL: string;
      TEST_POSTGRES_TEMPLATE: string;
      CLOUD_DB: D1Database;
      BACKFILL_DB: D1Database;
      MEDIA_DB: D1Database;
      HISTORY_DB: D1Database;
      HISTORY_BACKFILL_DB: D1Database;
      BRANCH_DB: D1Database;
      CR_DB: D1Database;
      VC_DB: D1Database;
      VC_MIGRATION_DB: D1Database;
      HEADERS_DB: D1Database;
      FREEZE_DB: D1Database;
      SESSIONS_DB: D1Database;
      BILLING_DB: D1Database;
      BILLING_SELF_DB: D1Database;
      REQUEST_DB: D1Database;
      MEMBERS_DB: D1Database;
      MEMBERS_SELF_DB: D1Database;
      ACCOUNT_DB: D1Database;
      PROJECTS_DB: D1Database;
      PROJECTS_MIGRATION_DB: D1Database;
    }
  }
}
