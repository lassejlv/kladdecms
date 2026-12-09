import { Hono } from "hono";
import { isCloudInstance } from "../services/auth";
import { workspaceForHost } from "../services/custom-domains";
import { databaseFor } from "../services/db";
import { instanceUrl, trustedOrigins } from "../services/instance";
import type { AppEnv } from "./handler";
import { serveMedia } from "./routes/delivery";
import { publicApi } from "./routes/public";

const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

const hostOf = (value: string) => {
  try {
    return new URL(value).hostname;
  } catch {
    return undefined;
  }
};

/**
 * Whether a request's Host is a customer's custom domain rather than one of the app's own hosts.
 * Only the cloud instance has custom domains; self-hosted instances serve the app on every host.
 */
export const isCustomHost = (env: Env, hostname: string) => {
  if (!isCloudInstance(env)) return false;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".workers.dev")) return false;
  const own = [instanceUrl(env), ...trustedOrigins(env)].map((origin) => hostOf(origin));
  return !own.includes(hostname);
};

/**
 * The public content API of one workspace at the root of its custom domain (/entries, /entries/:id,
 * /collections/:collection/entries/:slug), with the same handlers and cache headers as /api/v1/w/:workspace,
 * plus its media at /media/:id/:filename. Nothing else answers here. Unknown, pending and failed hosts get a plain 404.
 */
export const customHostApi = new Hono<AppEnv>()
  .use(async (c, next) => {
    const workspace = await workspaceForHost(databaseFor(c.env), new URL(c.req.url).hostname);
    if (!workspace) return notFound();
    c.set("hostWorkspace", workspace);
    return next();
  })
  .get("/media/:id/:filename", serveMedia)
  .route("/", publicApi)
  .notFound(notFound)
  .onError((error) => {
    console.error(error);
    return new Response("Internal server error", { status: 500, headers: { "Cache-Control": "no-store" } });
  });
