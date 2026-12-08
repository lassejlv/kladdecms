import { eq } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";
import type { Context } from "hono";
import { organization } from "../db/schema";
import { Auth } from "../services/auth";
import { Collections } from "../services/collections";
import { CustomDomains } from "../services/custom-domains";
import { Db } from "../services/db";
import { Entries } from "../services/entries";
import { Hostnames } from "../services/hostnames";
import { Workspace } from "../services/workspace";
import { type ApiError, NotFound, toErrorResponse, ValidationFailed, validationFailed } from "./errors";

export interface AppEnv {
  Bindings: Env;
  Variables: {
    /** Set on a custom domain: the workspace its Host serves, used instead of a `:workspace` path segment. */
    hostWorkspaceId?: string;
  };
}

/**
 * Who may call a route and which workspace it acts in:
 * - member: a signed-in user, in their active workspace (default)
 * - workspace: anyone, in the workspace named by the `:workspace` path segment
 * - user: a signed-in user, no workspace
 * - public: anyone, no workspace
 */
type Access = "member" | "workspace" | "user" | "public";

/** Services a route's program may use: workspace-scoped content only when the route has a workspace. */
export type ServicesFor<A extends Access> = A extends "member" | "workspace"
  ? Collections | Entries | CustomDomains | Auth
  : Auth;

/** Request-wide services: Db from the D1 binding, Auth from the request headers. */
const requestLayer = (env: Env, headers: Headers) =>
  Auth.layer(env, headers).pipe(Layer.provideMerge(Db.layer(env.DB)));

/** Content services bound to one workspace. */
export const contentLayer = (workspaceId: string) =>
  Entries.layer.pipe(
    Layer.provideMerge(Collections.layer),
    Layer.provide(Layer.succeed(Workspace, { id: workspaceId })),
  );

/** Everything a workspace-scoped route may use: content plus its custom domains. */
const workspaceLayer = (env: Env, workspaceId: string) =>
  Layer.mergeAll(
    contentLayer(workspaceId),
    CustomDomains.layer(env).pipe(
      Layer.provide(Hostnames.layer(env)),
      Layer.provide(Layer.succeed(Workspace, { id: workspaceId })),
    ),
  );

const workspaceBySlug = (slug: string | undefined) =>
  Db.use((db) =>
    db.run((d) =>
      d
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.slug, slug ?? ""))
        .limit(1),
    ),
  ).pipe(
    Effect.orDie,
    Effect.flatMap(([row]) =>
      row ? Effect.succeed(row.id) : Effect.fail(new NotFound({ message: `Workspace "${slug}" not found` })),
    ),
  );

interface RouteSpec<A extends Access, Params, Query, Body> {
  readonly access?: A;
  readonly params?: Schema.Decoder<Params>;
  readonly query?: Schema.Decoder<Query>;
  readonly body?: Schema.Decoder<Body>;
  readonly status?: 200 | 201;
  readonly cacheControl?: string;
}

interface RouteInput<Params, Query, Body> {
  readonly params: Params;
  readonly query: Query;
  readonly body: Body;
}

const decode = <A>(schema: Schema.Decoder<A>, target: string, input: unknown) =>
  Schema.decodeUnknownEffect(schema)(input, { errors: "all", onExcessProperty: "error" }).pipe(
    Effect.mapError(validationFailed(target)),
  );

const readJson = (c: Context<AppEnv>) =>
  Effect.tryPromise({
    try: () => c.req.json(),
    catch: () =>
      new ValidationFailed({
        message: "Invalid body",
        issues: [{ path: "body", message: "Expected a JSON request body" }],
      }),
  });

/**
 * The one adapter between Hono and Effect: checks access and resolves the workspace, decodes params,
 * query and body with Effect Schema, runs the program with the request's services, and turns the
 * result into JSON (or 204 when it returns nothing). Typed errors become the JSON error shape here;
 * defects reach Hono's onError as a 500.
 */
export const handler =
  <A extends Access = "member", Params = undefined, Query = undefined, Body = undefined, Out = unknown>(
    spec: RouteSpec<A, Params, Query, Body>,
    program: (input: RouteInput<Params, Query, Body>) => Effect.Effect<Out, ApiError, ServicesFor<A>>,
  ) =>
  (c: Context<AppEnv>): Promise<Response> =>
    Effect.gen(function* () {
      const access: Access = spec.access ?? "member";
      const { workspace: workspaceSlug, ...routeParams } = c.req.param() as Record<string, string>;
      const workspaceId =
        access === "member"
          ? (yield* Auth.use((auth) => auth.requireMember)).workspaceId
          : access === "workspace"
            ? (c.get("hostWorkspaceId") ?? (yield* workspaceBySlug(workspaceSlug)))
            : undefined;
      if (access === "user") yield* Auth.use((auth) => auth.requireUser);
      const params = spec.params ? yield* decode(spec.params, "params", routeParams) : undefined;
      const query = spec.query ? yield* decode(spec.query, "query", c.req.query()) : undefined;
      const body = spec.body ? yield* decode(spec.body, "body", yield* readJson(c)) : undefined;
      const run = program({ params, query, body } as RouteInput<Params, Query, Body>) as Effect.Effect<
        Out,
        ApiError,
        Collections | Entries | CustomDomains | Auth
      >;
      const result = yield* workspaceId === undefined
        ? (run as Effect.Effect<Out, ApiError, Auth>)
        : run.pipe(Effect.provide(workspaceLayer(c.env, workspaceId)));
      if (spec.cacheControl) c.header("Cache-Control", spec.cacheControl);
      return result === undefined ? c.body(null, 204) : c.json(result, spec.status ?? 200);
    }).pipe(
      Effect.catch((error: ApiError) => {
        const { status, body } = toErrorResponse(error);
        return Effect.succeed(c.json(body, status as 400 | 401 | 403 | 404 | 409, { "Cache-Control": "no-store" }));
      }),
      Effect.provide(requestLayer(c.env, c.req.raw.headers)),
      Effect.runPromise,
    );
