import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.CLOUD_DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.MEDIA_DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.HISTORY_DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.BRANCH_DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.CR_DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.VC_DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.HEADERS_DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.FREEZE_DB, env.TEST_MIGRATIONS);
await applyD1Migrations(env.SESSIONS_DB, env.TEST_MIGRATIONS);
