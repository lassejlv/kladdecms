import { env } from "cloudflare:workers";
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { Effect } from "effect";
import { app, servesPath } from "./api/app";
import { customHostApi, isCustomHost } from "./api/custom-host";
import { sweepDeletions } from "./services/account-deletion";
import { detachLapsed, refreshDue } from "./services/custom-domains";
import { Db } from "./services/db";
import { Hostnames } from "./services/hostnames";
import { isReadOnly } from "./services/maintenance";
import { withDatabaseScope, withRequestContext } from "./services/request-context";

/** One Worker: Hono serves the API, MCP and OAuth screens; TanStack Start renders everything else. */
const start = createServerEntry({
  fetch(request, opts) {
    if (servesPath(new URL(request.url).pathname)) return app.fetch(request, env);
    return handler.fetch(request, opts);
  },
});

export { RequestCounter } from "./services/request-limits";

export default {
  /** A customer's custom domain only gets the public content API; every other host gets the app. */
  fetch(request: Request, ...rest: Array<unknown>) {
    const customHost = isCustomHost(env, new URL(request.url).hostname);
    return withRequestContext(
      request,
      env,
      () =>
        customHost
          ? customHostApi.fetch(request, env)
          : (start.fetch as (request: Request, ...rest: Array<unknown>) => Promise<Response>)(request, ...rest),
      { customHost },
    );
  },
  /** Cron Trigger: pulls custom domain status from Cloudflare so pending domains go live without a visit, and continues account deletions. */
  scheduled(_controller: ScheduledController, workerEnv: Env, ctx: ExecutionContext) {
    if (isReadOnly(workerEnv)) return;
    ctx.waitUntil(
      withDatabaseScope(workerEnv, () =>
        Effect.runPromise(
          Effect.all([
            refreshDue(workerEnv),
            detachLapsed(workerEnv),
            Effect.promise(() =>
              sweepDeletions(workerEnv).catch((error) => console.error("Account deletion sweep failed", error)),
            ),
          ]).pipe(Effect.provide(Db.layer(workerEnv)), Effect.provide(Hostnames.layer(workerEnv))),
        ),
      ),
    );
  },
};
