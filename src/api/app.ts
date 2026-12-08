import { Hono } from "hono";
import { createAuth } from "../services/auth";
import { internalErrorBody, NotFound, toErrorResponse } from "./errors";
import type { AppEnv } from "./handler";
import { account } from "./routes/account";
import { admin } from "./routes/admin";
import { customDomainRoutes } from "./routes/custom-domains";
import { publicApi } from "./routes/public";

export const api = new Hono<AppEnv>()
  .basePath("/api")
  .on(["GET", "POST"], "/auth/*", (c) => createAuth(c.env).handler(c.req.raw))
  .route("/v1/admin/custom-domains", customDomainRoutes)
  .route("/v1/admin", admin)
  .route("/v1", account)
  .route("/v1/w/:workspace", publicApi)
  .notFound((c) => {
    const { status, body } = toErrorResponse(new NotFound({ message: `No route for ${c.req.method} ${c.req.path}` }));
    return c.json(body, status);
  })
  .onError((error, c) => {
    console.error(error);
    return c.json(internalErrorBody, 500);
  });
