import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { CustomDomains } from "../../services/custom-domains";
import { customDomainsConfig } from "../../services/hostnames";
import { NotFound, toErrorResponse } from "../errors";
import { type AppEnv, handler } from "../handler";

const DomainParams = Schema.Struct({ id: Schema.String });

/** Custom domains for the active workspace's content API. Cloud instance only: elsewhere every route is a 404. */
export const customDomainRoutes = new Hono<AppEnv>()
  .use(async (c, next) => {
    if (customDomainsConfig(c.env)) return next();
    const { status, body } = toErrorResponse(new NotFound({ message: "Custom domains are not available here" }));
    return c.json(body, status, { "Cache-Control": "no-store" });
  })
  .get(
    "/",
    handler({}, () =>
      CustomDomains.use((domains) =>
        Effect.all([domains.list, domains.limit], { concurrency: 2 }).pipe(
          Effect.map(([data, limit]) => ({ data, limit })),
        ),
      ),
    ),
  )
  .post(
    "/",
    handler({ body: Schema.Struct({ hostname: Schema.String }), status: 201 }, ({ body }) =>
      CustomDomains.use((domains) => domains.add(body.hostname)),
    ),
  )
  .patch(
    "/:id",
    handler(
      { params: DomainParams, body: Schema.Struct({ project: Schema.NullOr(Schema.String) }) },
      ({ params, body }) => CustomDomains.use((domains) => domains.setProject(params.id, body.project)),
    ),
  )
  .post(
    "/:id/refresh",
    handler({ params: DomainParams }, ({ params }) => CustomDomains.use((domains) => domains.refresh(params.id))),
  )
  .delete(
    "/:id",
    handler({ params: DomainParams }, ({ params }) => CustomDomains.use((domains) => domains.remove(params.id))),
  );
