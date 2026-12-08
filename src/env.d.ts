/**
 * Optional Worker secret, so it is not in wrangler.jsonc and `wrangler types` cannot see it.
 * Unset or anything but "true" means self-hosted; the hosted instance sets it with
 * `wrangler secret put IS_CLOUD_INSTANCE`, which survives every deploy.
 */
interface Env {
  IS_CLOUD_INSTANCE?: string;
}
