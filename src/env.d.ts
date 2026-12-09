/**
 * Optional settings and bindings. `wrangler types` reads only wrangler.jsonc, the self-host template, which
 * binds DB and STORAGE and needs ADMIN_EMAIL and BETTER_AUTH_SECRET; everything else has a default.
 */
interface Env {
  /**
   * The instance's canonical origin. Unset (the Deploy button), the first request's origin is used
   * (src/server.ts); set it when the instance moves to a custom domain.
   */
  BETTER_AUTH_URL?: string;
  /** Extra origins Better Auth accepts requests from, comma separated. */
  TRUSTED_ORIGINS?: string;
  /** "capture" keeps mail in memory (tests); otherwise Cloudflare Email Sending through EMAIL, if bound. */
  MAIL_TRANSPORT?: string;
  MAIL_FROM?: string;
  /** Cloudflare Email Sending. Without it, mail is skipped and logged. */
  EMAIL?: SendEmail;
  MEDIA_MAX_FILE_MB?: string;
  MEDIA_QUOTA_MB?: string;
  /** X-Kladde-StorageRegion fallbacks: the D1 primary's region and the R2 bucket's location. */
  D1_REGION?: string;
  R2_REGION?: string;
  /** Cloud instance custom domains (Cloudflare for SaaS): the zone and the CNAME target customers point at. */
  CF_ZONE_ID?: string;
  CUSTOM_DOMAIN_TARGET?: string;
  /** Cloud instance API request counting (docs/billing.md). */
  REQUEST_COUNTER?: DurableObjectNamespace<import("./services/request-limits").RequestCounter>;
  /**
   * Unset or anything but "true" means self-hosted; the hosted instance sets it with
   * `wrangler secret put IS_CLOUD_INSTANCE`, which survives every deploy.
   */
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
  /** Comma-separated accounts (case-insensitive) whose own workspaces have no plan limits, like the instance admin's. */
  EXEMPT_EMAILS?: string;
  /** The whsec_ secret of the Polar webhook endpoint pointing at /api/v1/billing/webhook. */
  POLAR_WEBHOOK_SECRET?: string;
  /** "sandbox" talks to sandbox-api.polar.sh; anything else to api.polar.sh. */
  POLAR_SERVER?: string;
  /** Polar product ids of kladde Pro, monthly and yearly (wrangler.prod.jsonc vars). */
  POLAR_PRODUCT_PRO_MONTHLY?: string;
  POLAR_PRODUCT_PRO_YEARLY?: string;
}
