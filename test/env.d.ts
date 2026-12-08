import type { D1Migration } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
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
    }
  }
}
