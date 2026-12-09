import { applyD1Migrations, env } from "cloudflare:test";
import postgres from "postgres";

/** Every database binding a test file may use; each starts empty and migrated. */
const bindings = [
  "DB",
  "CLOUD_DB",
  "MEDIA_DB",
  "HISTORY_DB",
  "BRANCH_DB",
  "CR_DB",
  "VC_DB",
  "HEADERS_DB",
  "FREEZE_DB",
  "SESSIONS_DB",
  "BILLING_DB",
  "BILLING_SELF_DB",
  "REQUEST_DB",
  "MEMBERS_DB",
  "MEMBERS_SELF_DB",
  "ACCOUNT_DB",
  "PROJECTS_DB",
] as const;

if (env.DB_DRIVER === "postgres") {
  // Each binding becomes a Hyperdrive-shaped object on its own database, copied from the migrated template.
  const admin = postgres(env.TEST_POSTGRES_URL, { max: 1, fetch_types: false, onnotice: () => {} });
  const run = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  try {
    for (const name of bindings) {
      const database = `kt_${run}_${name.toLowerCase()}`;
      await admin.unsafe(`create database "${database}" template "${env.TEST_POSTGRES_TEMPLATE}"`);
      const url = new URL(env.TEST_POSTGRES_URL);
      url.pathname = `/${database}`;
      Object.assign(env, { [name]: { connectionString: url.toString() } });
    }
  } finally {
    await admin.end();
  }
} else {
  for (const name of bindings) await applyD1Migrations(env[name], env.TEST_MIGRATIONS);
}
