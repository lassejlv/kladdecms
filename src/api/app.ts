import { type Context, Hono } from "hono";
import { cors } from "hono/cors";
import { handleMcp } from "../mcp/server";
import { oauthPages } from "../oauth/pages";
import { createAuth } from "../services/auth";
import { isReadOnly, isReadOnlyError, readOnlyMessage, readOnlyRetryAfter } from "../services/maintenance";
import { internalErrorBody, NotFound, ReadOnly, toErrorResponse } from "./errors";
import type { AppEnv } from "./handler";
import { account } from "./routes/account";
import { admin } from "./routes/admin";
import { billingRoutes, billingWebhook } from "./routes/billing";
import { customDomainRoutes } from "./routes/custom-domains";
import { delivery } from "./routes/delivery";
import { invitationRoutes } from "./routes/invitations";
import { memberRoutes } from "./routes/members";
import { publicApi } from "./routes/public";

/** Browser-based MCP clients (e.g. the MCP Inspector) call discovery, token and /mcp cross-origin, without cookies. */
const mcpCors = cors({
  origin: "*",
  allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowHeaders: [
    "authorization",
    "content-type",
    "dpop",
    "mcp-protocol-version",
    "mcp-method",
    "mcp-name",
    "mcp-session-id",
  ],
  exposeHeaders: ["www-authenticate", "mcp-session-id", "mcp-protocol-version"],
  maxAge: 86400,
});

const readOnlyResponse = (c: Context<AppEnv>) =>
  c.json(toErrorResponse(new ReadOnly({ message: readOnlyMessage })).body, 503, {
    "Retry-After": readOnlyRetryAfter,
    "Cache-Control": "no-store",
  });

/** Every write arrives as POST, PUT, PATCH or DELETE; /mcp sends reads that way too, so its write tools check themselves. */
const isWriteRequest = (c: Context<AppEnv>) =>
  !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.path !== "/mcp";

const api = new Hono<AppEnv>()
  .use("/auth/oauth2/*", mcpCors)
  .use("/auth/jwks", mcpCors)
  // Members and invitations go through /v1/admin/members, which applies roles and plan limits; of Better
  // Auth's own organization endpoints only switching the active workspace stays reachable.
  .all("/auth/organization/:action", (c, next) =>
    c.req.param("action") === "set-active" ? next() : Promise.resolve(c.notFound()),
  )
  .on(["GET", "POST"], "/auth/*", (c) => createAuth(c.env).handler(c.req.raw))
  .route("/v1/admin/custom-domains", customDomainRoutes)
  .route("/v1/admin/billing", billingRoutes)
  .route("/v1/admin/members", memberRoutes)
  .route("/v1/invitations", invitationRoutes)
  .route("/v1/billing", billingWebhook)
  .route("/v1/admin", admin)
  .route("/v1", account)
  .route("/v1/w/:workspace/p/:project", publicApi)
  .route("/v1/w/:workspace", publicApi);

export const app = new Hono<AppEnv>()
  .use((c, next) => (isReadOnly(c.env) && isWriteRequest(c) ? Promise.resolve(readOnlyResponse(c)) : next()))
  .use("/.well-known/*", mcpCors)
  .get("/.well-known/*", (c) => createAuth(c.env).handler(c.req.raw))
  .use("/mcp", mcpCors)
  .all("/mcp", (c) => handleMcp(c.env, c.req.raw))
  .route("/oauth", oauthPages)
  .route("/api", api)
  .route("/", delivery)
  .notFound((c) => {
    const { status, body } = toErrorResponse(new NotFound({ message: `No route for ${c.req.method} ${c.req.path}` }));
    return c.json(body, status);
  })
  .onError((error, c) => {
    if (isReadOnlyError(error)) return readOnlyResponse(c);
    console.error(error);
    return c.json(internalErrorBody(), 500);
  });

/** Paths the Hono app serves; TanStack Start renders the rest. */
export const servesPath = (pathname: string) =>
  pathname === "/mcp" ||
  pathname === "/api" ||
  pathname.startsWith("/api/") ||
  pathname.startsWith("/media/") ||
  pathname.startsWith("/oauth/") ||
  pathname.startsWith("/.well-known/oauth-") ||
  pathname.startsWith("/.well-known/openid-configuration");
