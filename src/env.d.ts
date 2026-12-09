/**
 * Optional Worker secret, so it is not in wrangler.jsonc and `wrangler types` cannot see it.
 * Unset or anything but "true" means self-hosted; the hosted instance sets it with
 * `wrangler secret put IS_CLOUD_INSTANCE`, which survives every deploy.
 */
interface Env {
  IS_CLOUD_INSTANCE?: string;
  /** Zone-scoped Cloudflare API token for custom hostnames (SSL and Certificates Write). Cloud instance only. */
  CF_SAAS_TOKEN?: string;
  /** "true" freezes every write with 503 read_only while reads keep working (`wrangler secret put`/`delete`). */
  MAINTENANCE_READONLY?: string;
  /** "postgres" makes `DB` a Hyperdrive binding in front of PostgreSQL; unset or "d1" keeps D1. */
  DB_DRIVER?: string;
  /** Postgres only: the database's region for X-Kladde-StorageRegion (Hyperdrive reports none). */
  DB_REGION?: string;
  /** Postgres only, optional: a Hyperdrive config with query caching on, used for public reads. */
  DB_CACHED?: Hyperdrive;
  /** Cloud instance billing: a Polar organization access token. Billing and plan limits are off until it is set. */
  POLAR_ACCESS_TOKEN?: string;
  /** The whsec_ secret of the Polar webhook endpoint pointing at /api/v1/billing/webhook. */
  POLAR_WEBHOOK_SECRET?: string;
  /** "sandbox" talks to sandbox-api.polar.sh; anything else to api.polar.sh. */
  POLAR_SERVER?: string;
  /** Polar product ids of kladde Pro, monthly and yearly (wrangler.jsonc vars). */
  POLAR_PRODUCT_PRO_MONTHLY?: string;
  POLAR_PRODUCT_PRO_YEARLY?: string;
}
