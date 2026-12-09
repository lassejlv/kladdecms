import { currentRequest } from "./request-context";

/**
 * The instance's canonical origin: BETTER_AUTH_URL, or, when it is unset (a Deploy to Cloudflare
 * instance on workers.dev), the origin of the request being served. Empty outside a request.
 */
export const instanceUrl = (env: Pick<Env, "BETTER_AUTH_URL">) =>
  env.BETTER_AUTH_URL?.trim() || currentRequest()?.origin || "";

/** Extra origins Better Auth accepts requests from (TRUSTED_ORIGINS, comma separated). */
export const trustedOrigins = (env: Pick<Env, "TRUSTED_ORIGINS">) =>
  (env.TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
