import { and, eq } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { organization, projects } from "../db/schema";
import { Auth } from "../services/auth";
import { Billing } from "../services/billing";
import { Branches, findBranch } from "../services/branches";
import { ChangeRequests } from "../services/change-requests";
import { Collections } from "../services/collections";
import { ConnectedApps } from "../services/connected-apps";
import { CustomDomains } from "../services/custom-domains";
import { Db } from "../services/db";
import { Entries } from "../services/entries";
import { History } from "../services/history";
import { Hostnames } from "../services/hostnames";
import { Media } from "../services/media";
import { Members } from "../services/members";
import { PreviewTokens, verifyPreviewToken } from "../services/preview-tokens";
import { Projects, projectByIdOrDefault, projectBySlug } from "../services/projects";
import { currentRequest, RequestContext } from "../services/request-context";
import { requestLimit } from "../services/request-limits";
import { Storage } from "../services/storage";
import { type ProjectRef, Workspace } from "../services/workspace";
import { WorkspaceSettings } from "../services/workspace-settings";
import {
  type ApiError,
  NotFound,
  toErrorResponse,
  Unauthorized,
  ValidationFailed,
  validationFailed,
  versionControlDisabled,
} from "./errors";

export interface AppEnv {
  Bindings: Env;
  Variables: {
    /** Set on a custom domain: the workspace its Host serves, used instead of a `:workspace` path segment. */
    hostWorkspace?: {
      readonly id: string;
      readonly slug: string;
      readonly host: string;
      readonly project: ProjectRef;
    };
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
  ?
      | Collections
      | Projects
      | Entries
      | History
      | Branches
      | PreviewTokens
      | ChangeRequests
      | WorkspaceSettings
      | Media
      | ConnectedApps
      | CustomDomains
      | Auth
      | Storage
      | Billing
      | Members
      | Db
  : Auth | Storage | Billing | Db;

/**
 * Request-wide services: Db from the D1 binding, Auth from the request headers, Storage from the R2 binding,
 * and the request id, read once when the route is called.
 */
const requestLayer = (env: Env, headers: Headers) =>
  Layer.mergeAll(
    Auth.layer(env, headers),
    Storage.layer(env),
    Billing.layer(env),
    Layer.succeed(RequestContext, { id: currentRequest()?.id }),
  ).pipe(Layer.provideMerge(Db.layer(env)));

/** Content services bound to one workspace and branch, acting as `workspace.userId` when someone is signed in. */
export const contentLayer = (workspace: Workspace["Service"]) =>
  Layer.mergeAll(
    Entries.layer,
    ConnectedApps.layer,
    Branches.layer,
    PreviewTokens.layer,
    ChangeRequests.layer,
    WorkspaceSettings.layer,
    Projects.layer,
  ).pipe(
    Layer.provideMerge(Layer.mergeAll(Collections.layer, Media.layer)),
    Layer.provideMerge(History.layer),
    Layer.provide(Layer.succeed(Workspace, workspace)),
  );

/** Everything a workspace-scoped route may use: content, its custom domains and its members. */
const workspaceLayer = (env: Env, workspace: Workspace["Service"]) =>
  Layer.mergeAll(
    contentLayer(workspace),
    Members.layer(env).pipe(Layer.provide(Layer.succeed(Workspace, workspace))),
    CustomDomains.layer(env).pipe(
      Layer.provide(Hostnames.layer(env)),
      Layer.provide(Layer.succeed(Workspace, workspace)),
    ),
  );

/** A public route's workspace and project, in one query: the project named in the path, else the default one. */
const workspaceBySlug = (slug: string | undefined, project: string | undefined) =>
  Db.use((db) =>
    db.run((d) =>
      d
        .select({
          id: organization.id,
          slug: organization.slug,
          project: { id: projects.id, slug: projects.slug, isDefault: projects.isDefault },
        })
        .from(organization)
        .leftJoin(
          projects,
          and(
            eq(projects.organizationId, organization.id),
            project === undefined ? eq(projects.isDefault, true) : eq(projects.slug, project),
          ),
        )
        .where(eq(organization.slug, slug ?? ""))
        .limit(1),
    ),
  ).pipe(
    Effect.orDie,
    Effect.flatMap(([row]) => {
      if (!row) return Effect.fail(new NotFound({ message: `Workspace "${slug}" not found` }));
      if (!row.project) return Effect.fail(new NotFound({ message: `Project "${project ?? "default"}" not found` }));
      return Effect.succeed({ id: row.id, slug: row.slug, project: row.project });
    }),
  );

/** The cookie holding the project the admin works in; absent (or not one of the workspace's) means the default project. */
export const projectCookie = "kladde_project";

/** An admin request's project: `?project=<slug>` first (unknown slugs are 404), then the admin's cookie. */
const resolveProject = (workspaceId: string, slug: string | undefined, cookie: string | undefined) =>
  Effect.gen(function* () {
    const project = yield* Db.use((db) =>
      db.run((d) =>
        slug === undefined ? projectByIdOrDefault(d, workspaceId, cookie) : projectBySlug(d, workspaceId, slug),
      ),
    ).pipe(Effect.orDie);
    if (!project) return yield* new NotFound({ message: `Project "${slug ?? "default"}" not found` });
    return project;
  });

/** Whether a workspace has version control (history, branches, change requests) turned on. */
export const versionControlOn = (workspaceId: string) =>
  Db.use((db) =>
    db.run((d) =>
      d.select({ on: organization.versionControl }).from(organization).where(eq(organization.id, workspaceId)).limit(1),
    ),
  ).pipe(
    Effect.orDie,
    Effect.map(([row]) => row?.on === true),
  );

/** The cookie holding the branch the admin works on; absent means main. */
export const branchCookie = "kladde_branch";

/** A request's branch: `?ref=<name>` first (main or unknown names are explicit), then the admin's cookie. */
const resolveBranch = (workspaceId: string, ref: string | undefined, cookie: string | undefined) =>
  Effect.gen(function* () {
    if (ref === "main" || (ref === undefined && !cookie)) return undefined;
    const by = ref === undefined ? { id: cookie ?? "" } : { name: ref };
    const branch = yield* Db.use((db) => db.run((d) => findBranch(d, workspaceId, by))).pipe(Effect.orDie);
    if (!branch && ref !== undefined) return yield* new NotFound({ message: `Branch "${ref}" not found` });
    return branch;
  });

interface RouteSpec<A extends Access, Params, Query, Body> {
  readonly access?: A;
  /** The route belongs to version control: 404 version_control_disabled while the workspace has it off. */
  readonly versionControl?: boolean;
  readonly params?: Schema.Decoder<Params>;
  readonly query?: Schema.Decoder<Query>;
  readonly body?: Schema.Decoder<Body>;
  readonly status?: 200 | 201;
  readonly cacheControl?: string;
  /** A workspace route outside the public content API (media files): not counted as an API request. */
  readonly uncounted?: boolean;
}

interface RouteInput<Params, Query, Body> {
  readonly params: Params;
  readonly query: Query;
  readonly body: Body;
  /** The raw request, for routes that stream their body (uploads) or read its headers. */
  readonly request: Request;
  readonly env: Env;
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
 * result into JSON (or 204 when it returns nothing; a Response passes through as is). Typed errors become the JSON error shape here;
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
      const { workspace: workspaceSlug, ...allParams } = c.req.param() as Record<string, string>;
      // On public routes `:project` picks the project; admin routes (/projects/:project) keep it as their own.
      const { project: projectParam, ...publicParams } = allParams;
      const routeParams = access === "workspace" ? publicParams : allParams;
      const { ref, ...requestQuery } = c.req.query();
      // On admin routes `?project=` picks the project instead of the cookie.
      const { project: projectQuery, ...memberQuery } = requestQuery;
      const rawQuery = access === "member" ? memberQuery : requestQuery;
      const member = access === "member" ? yield* Auth.use((auth) => auth.requireMember) : undefined;
      const scope = member
        ? {
            id: member.workspaceId,
            userId: member.user.id,
            role: member.role,
            project: yield* resolveProject(member.workspaceId, projectQuery, getCookie(c, projectCookie)),
          }
        : access === "workspace"
          ? (c.get("hostWorkspace") ?? (yield* workspaceBySlug(workspaceSlug, projectParam)))
          : undefined;
      // Public content API requests count towards the workspace's monthly limit (cloud billing only).
      const limited =
        access === "workspace" && scope && spec.uncounted !== true ? requestLimit(c.env, scope.id) : undefined;
      if (limited) return limited;
      // History, branches and change requests exist only while the workspace has version control on.
      const branchRef = ref !== undefined && ref !== "main";
      const cookie = access === "member" ? getCookie(c, branchCookie) : undefined;
      const gated = spec.versionControl === true || branchRef;
      const versionControl =
        scope && (gated || (cookie && ref === undefined)) ? yield* versionControlOn(scope.id) : false;
      if (scope && gated && !versionControl) return yield* versionControlDisabled();
      // Anyone may read main; reading a branch through the public API takes a preview token.
      const preview = access === "workspace" && branchRef;
      if (preview && scope) {
        const allowed = yield* Db.use((db) =>
          db.run((d) => verifyPreviewToken(d, scope.id, c.req.header("authorization"))),
        ).pipe(Effect.orDie);
        if (!allowed) {
          return yield* new Unauthorized({
            message: "Reading a branch takes a preview token: Authorization: Bearer kpt_…",
          });
        }
      }
      const workspace: Workspace["Service"] | undefined = scope && {
        ...scope,
        branch:
          access === "member" || preview
            ? yield* resolveBranch(scope.id, ref, versionControl ? cookie : undefined)
            : undefined,
      };
      if (access === "user") yield* Auth.use((auth) => auth.requireUser);
      const params = spec.params ? yield* decode(spec.params, "params", routeParams) : undefined;
      const query = spec.query ? yield* decode(spec.query, "query", rawQuery) : undefined;
      const body = spec.body ? yield* decode(spec.body, "body", yield* readJson(c)) : undefined;
      const run = program({ params, query, body, request: c.req.raw, env: c.env } as RouteInput<
        Params,
        Query,
        Body
      >) as Effect.Effect<
        Out,
        ApiError,
        | Collections
        | Projects
        | Entries
        | History
        | Branches
        | PreviewTokens
        | Media
        | ConnectedApps
        | CustomDomains
        | Auth
        | Storage
        | Billing
        | Members
        | Db
      >;
      const result = yield* workspace === undefined
        ? (run as Effect.Effect<Out, ApiError, Auth | Storage | Billing | Db>)
        : run.pipe(Effect.provide(workspaceLayer(c.env, workspace)));
      if (result instanceof Response) return result;
      if (spec.cacheControl) c.header("Cache-Control", preview ? "private, no-store" : spec.cacheControl);
      return result === undefined ? c.body(null, 204) : c.json(result, spec.status ?? 200);
    }).pipe(
      Effect.catch((error: ApiError) =>
        RequestContext.use(({ id }) => {
          const { status, body } = toErrorResponse(error, id);
          return Effect.succeed(
            c.json(body, status as 400 | 401 | 403 | 404 | 409 | 413 | 415 | 503, { "Cache-Control": "no-store" }),
          );
        }),
      ),
      Effect.provide(requestLayer(c.env, c.req.raw.headers)),
      Effect.runPromise,
    );
