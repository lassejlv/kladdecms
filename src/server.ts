import { env } from "cloudflare:workers";
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { Effect } from "effect";
import { api } from "./api/app";
import { customHostApi, isCustomHost } from "./api/custom-host";
import { refreshDue } from "./services/custom-domains";
import { Db } from "./services/db";
import { Hostnames } from "./services/hostnames";

/** One Worker: Hono serves /api/*, TanStack Start renders everything else. */
const app = createServerEntry({
  fetch(request, opts) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) return api.fetch(request, env);
    return handler.fetch(request, opts);
  },
});

export default {
  /** A customer's custom domain only gets the public content API; every other host gets the app. */
  fetch(request: Request, ...rest: Array<unknown>) {
    if (isCustomHost(env, new URL(request.url).hostname)) return customHostApi.fetch(request, env);
    return (app.fetch as (request: Request, ...rest: Array<unknown>) => Promise<Response>)(request, ...rest);
  },
  /** Cron Trigger: pulls custom domain status from Cloudflare so pending domains go live without a visit. */
  scheduled(_controller: ScheduledController, workerEnv: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      Effect.runPromise(
        refreshDue(workerEnv).pipe(Effect.provide(Db.layer(workerEnv.DB)), Effect.provide(Hostnames.layer(workerEnv))),
      ),
    );
  },
};
