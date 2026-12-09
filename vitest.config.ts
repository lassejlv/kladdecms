import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";
import { prepareTemplate, template } from "./test/postgres";

/** KLADDE_TEST_DRIVER=postgres runs the suite on Postgres (TEST_POSTGRES_URL, default: the local Docker one). */
const postgresUrl =
  process.env.KLADDE_TEST_DRIVER === "postgres"
    ? (process.env.TEST_POSTGRES_URL ?? "postgres://kladde:kladde@localhost:5432/kladde")
    : undefined;

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./drizzle");
  if (postgresUrl) await prepareTemplate(postgresUrl);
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
            // The production-like settings the tests assert on; the self-host template (wrangler.jsonc) leaves them unset.
            MAIL_FROM: "noreply@kladdecms.com",
            CF_ZONE_ID: "e754106ae8b8a471185cb10e8dd1d159",
            CUSTOM_DOMAIN_TARGET: "customers.kladdecms.com",
            MEDIA_MAX_FILE_MB: "25",
            MEDIA_QUOTA_MB: "1024",
            D1_REGION: "WEUR",
            R2_REGION: "WEUR",
            ...(postgresUrl
              ? {
                  DB_DRIVER: "postgres",
                  DB_REGION: "LOCAL",
                  TEST_POSTGRES_URL: postgresUrl,
                  TEST_POSTGRES_TEMPLATE: template,
                }
              : {}),
          },
          durableObjects: { REQUEST_COUNTER: "RequestCounter" },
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
            BILLING_DB: "kladdecms-test-billing",
            BILLING_SELF_DB: "kladdecms-test-billing-self",
            REQUEST_DB: "kladdecms-test-requests",
            MEMBERS_DB: "kladdecms-test-members",
            MEMBERS_SELF_DB: "kladdecms-test-members-self",
            ACCOUNT_DB: "kladdecms-test-account-deletion",
            PROJECTS_DB: "kladdecms-test-projects",
            PROJECTS_MIGRATION_DB: "kladdecms-test-projects-migration",
          },
        },
      }),
    ],
    // scripts/ holds Bun tests for the Node-side tools (`bun run test:copy`), not Worker tests.
    test: { setupFiles: ["./test/setup.ts"], fsModuleCache: false, exclude: [...configDefaults.exclude, "scripts/**"] },
  };
});
