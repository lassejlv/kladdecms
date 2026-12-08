import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./drizzle");
  return {
    plugins: [
      cloudflareTest({
        main: "./test/worker.ts",
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            BETTER_AUTH_SECRET: "test-secret-0123456789abcdefghijklmnopqrstuvwxyz",
            BETTER_AUTH_URL: "http://localhost:5173",
            TRUSTED_ORIGINS: "",
            ADMIN_EMAIL: "Admin@Example.com",
            IS_CLOUD_INSTANCE: "false",
            MAIL_TRANSPORT: "capture",
          },
          d1Databases: {
            DB: "kladdecms-test",
            CLOUD_DB: "kladdecms-test-cloud",
            BACKFILL_DB: "kladdecms-test-backfill",
            MEDIA_DB: "kladdecms-test-media",
            HISTORY_DB: "kladdecms-test-history",
            HISTORY_BACKFILL_DB: "kladdecms-test-history-backfill",
            BRANCH_DB: "kladdecms-test-branch",
            CR_DB: "kladdecms-test-change-requests",
            VC_DB: "kladdecms-test-version-control",
            VC_MIGRATION_DB: "kladdecms-test-version-control-migration",
            HEADERS_DB: "kladdecms-test-headers",
            FREEZE_DB: "kladdecms-test-freeze",
            SESSIONS_DB: "kladdecms-test-sessions",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"], fsModuleCache: false },
  };
});
