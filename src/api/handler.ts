import { Effect, Layer, Schema } from "effect";
import type { Context } from "hono";
import { Auth } from "../services/auth";
import { Collections } from "../services/collections";
import { Db } from "../services/db";
import { Entries } from "../services/entries";
import { type ApiError, toErrorResponse, ValidationFailed, validationFailed } from "./errors";

export interface AppEnv {
  Bindings: Env;
}

export type ApiServices = Collections | Entries | Auth;

/** Builds the request's services: Db from the D1 binding, Auth from the request headers. */
const requestLayer = (env: Env, headers: Headers): Layer.Layer<ApiServices> =>
  Layer.mergeAll(
    Entries.layer.pipe(Layer.provideMerge(Collections.layer), Layer.provide(Db.layer(env.DB))),
    Auth.layer(env, headers),
  );

interface RouteSpec<Params, Query, Body> {
  readonly params?: Schema.Decoder<Params>;
  readonly query?: Schema.Decoder<Query>;
  readonly body?: Schema.Decoder<Body>;
  /** Skip the admin session check. Routes are admin-only unless marked public. */
  readonly public?: boolean;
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
 * The one adapter between Hono and Effect: decodes params, query and body with Effect Schema,
 * enforces the admin session, runs the program with the request's services, and turns the
 * result into JSON (or 204 when it returns nothing). Typed errors become the JSON error shape
 * here; defects reach Hono's onError as a 500.
 */
export const handler =
  <Params = undefined, Query = undefined, Body = undefined, A = unknown>(
    spec: RouteSpec<Params, Query, Body>,
    program: (input: RouteInput<Params, Query, Body>) => Effect.Effect<A, ApiError, ApiServices>,
  ) =>
  (c: Context<AppEnv>): Promise<Response> =>
    Effect.gen(function* () {
      if (!spec.public) yield* Auth.use((auth) => auth.requireUser);
      const params = spec.params ? yield* decode(spec.params, "params", c.req.param()) : undefined;
      const query = spec.query ? yield* decode(spec.query, "query", c.req.query()) : undefined;
      const body = spec.body ? yield* decode(spec.body, "body", yield* readJson(c)) : undefined;
      const result = yield* program({ params, query, body } as RouteInput<Params, Query, Body>);
      if (spec.cacheControl) c.header("Cache-Control", spec.cacheControl);
      return result === undefined ? c.body(null, 204) : c.json(result, spec.status ?? 200);
    }).pipe(
      Effect.catch((error: ApiError) => {
        const { status, body } = toErrorResponse(error);
        return Effect.succeed(c.json(body, status as 400 | 401 | 404 | 409, { "Cache-Control": "no-store" }));
      }),
      Effect.provide(requestLayer(c.env, c.req.raw.headers)),
      Effect.runPromise,
    );
