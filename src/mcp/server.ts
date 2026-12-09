import { requireMcpAuth } from "@better-auth/mcp";
import {
  type AuthInfo,
  type CallToolResult,
  createMcpHandler,
  McpServer,
  requireScopes,
  type ScopeChallengeHandler,
} from "@modelcontextprotocol/server";
import { eq } from "drizzle-orm";
import { Effect, Layer, Schema } from "effect";
import {
  type ApiError,
  internalErrorBody,
  NotFound,
  ReadOnly,
  toErrorResponse,
  ValidationFailed,
  versionControlDisabled,
} from "../api/errors";
import { contentLayer } from "../api/handler";
import { organization } from "../db/schema";
import { Slug } from "../domain/fields";
import { atLeast, type Role } from "../domain/roles";
import { createAuth, McpScope, mcpResource, WORKSPACE_CLAIM } from "../services/auth";
import { Billing } from "../services/billing";
import { Branches, CreateBranch, findBranch } from "../services/branches";
import { ChangeRequests, OpenChangeRequest } from "../services/change-requests";
import { Collections, CreateCollection, UpdateCollection } from "../services/collections";
import { Db, databaseFor } from "../services/db";
import { CreateEntry, Entries, type Entry, Status, UpdateEntry } from "../services/entries";
import { instanceUrl } from "../services/instance";
import { isReadOnly, isReadOnlyError, readOnlyMessage } from "../services/maintenance";
import { CreateProject, Projects, projectByIdOrDefault, projectBySlug } from "../services/projects";
import { Storage } from "../services/storage";
import { hasClientAccess, memberRole } from "../services/workspaces";

/** Effect Schema as the Standard Schema + JSON Schema pair the MCP SDK takes for tool input. */
const input = <S extends Schema.Decoder<unknown>>(schema: S) =>
  Schema.toStandardJSONSchemaV1(
    Schema.toStandardSchemaV1(schema, { parseOptions: { errors: "all", onExcessProperty: "error" } }),
  );

const json = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value as Record<string, unknown>,
});

export const toolError = (error: ApiError): CallToolResult => {
  const { body } = toErrorResponse(error);
  const issues = body.error.issues?.map((issue) => `\n- ${issue.path}: ${issue.message}`).join("") ?? "";
  return {
    isError: true,
    content: [{ type: "text", text: `${body.error.message}${issues}` }],
    structuredContent: body as unknown as Record<string, unknown>,
  };
};

/**
 * A defect (a failed query, a bug) is logged with the request id and answered like the REST API's 500:
 * the client never sees the SQL, its parameters or a stack.
 */
const defectResult = (defect: unknown): CallToolResult => {
  if (isReadOnlyError(defect)) return toolError(new ReadOnly({ message: readOnlyMessage }));
  console.error(defect);
  const body = internalErrorBody();
  return {
    isError: true,
    content: [{ type: "text", text: body.error.message }],
    structuredContent: body as unknown as Record<string, unknown>,
  };
};

/** Read tools accept either scope: write implies read. */
const readScope: ScopeChallengeHandler = ({ authInfo }) =>
  authInfo?.scopes.some((scope) => scope === McpScope.read || scope === McpScope.write)
    ? undefined
    : { scopes: [McpScope.read] };
const writeScope = requireScopes(McpScope.write);

const Limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
const EntryId = Schema.String.annotate({ description: "Entry id" });
const CollectionSlug = Slug.annotate({ description: "Collection slug" });
const ProjectParam = Schema.optionalKey(
  Slug.annotate({ description: "Project slug (see list_projects). Omit for the workspace's default project." }),
);
const Ref = Schema.optionalKey(
  Schema.String.annotate({ description: "Branch to read or write (see list_branches). Omit for main." }),
);

/**
 * The tools, thin over the workspace-scoped Collections and Entries services: every call runs in the
 * workspace the access token was issued for.
 */
const buildServer = (env: Env, workspaceId: string, userId: string, role: Role, versionControl: boolean) => {
  const server = new McpServer({ name: "kladdecms", version: "1.0.0" });
  /** Runs a tool's program on main, or on the branch `ref` names. */
  const run = <A>(
    program: Effect.Effect<A, ApiError, Collections | Entries | Branches | ChangeRequests | Projects>,
    ref?: string | undefined,
    projectSlug?: string | undefined,
  ): Promise<CallToolResult> =>
    Effect.gen(function* () {
      const project = yield* Db.use((db) =>
        db.run((d) =>
          projectSlug === undefined
            ? projectByIdOrDefault(d, workspaceId, undefined)
            : projectBySlug(d, workspaceId, projectSlug),
        ),
      ).pipe(Effect.orDie);
      if (!project) return yield* new NotFound({ message: `Project "${projectSlug ?? "default"}" not found` });
      if (ref !== undefined && ref !== "main" && !versionControl) return yield* versionControlDisabled();
      const branch =
        ref === undefined || ref === "main"
          ? undefined
          : yield* Db.use((db) => db.run((d) => findBranch(d, workspaceId, { name: ref }))).pipe(
              Effect.orDie,
              Effect.flatMap((found) =>
                found ? Effect.succeed(found) : Effect.fail(new NotFound({ message: `Branch "${ref}" not found` })),
              ),
            );
      return yield* program.pipe(Effect.provide(contentLayer({ id: workspaceId, userId, role, branch, project })));
    }).pipe(
      Effect.map(json),
      Effect.catch((error: ApiError) => Effect.succeed(toolError(error))),
      Effect.provide(Layer.mergeAll(Storage.layer(env), Billing.layer(env)).pipe(Layer.provideMerge(Db.layer(env)))),
      Effect.catchDefect((defect) => Effect.succeed(defectResult(defect))),
      Effect.runPromise,
    );
  /** A write tool's run: refused during read-only maintenance, before it reaches the database. */
  const runWrite: typeof run = (program, ref, project) =>
    isReadOnly(env)
      ? Promise.resolve(toolError(new ReadOnly({ message: readOnlyMessage })))
      : run(program, ref, project);
  const read = { readOnlyHint: true, openWorldHint: false } as const;
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

  server.registerTool(
    "list_projects",
    {
      title: "List projects",
      description:
        "Lists the workspace's projects (one site or app each), the default project first, with collection and entry counts. Pass a project's slug as 'project' to the collection and entry tools.",
      inputSchema: input(Schema.Struct({})),
      annotations: read,
      scopeChallenge: readScope,
    },
    () => run(Projects.use((projects) => projects.list).pipe(Effect.map((data) => ({ data })))),
  );

  server.registerTool(
    "list_collections",
    {
      title: "List collections",
      description:
        "Lists one project's collections with their field schemas and entry counts (the default project unless 'project' is set).",
      inputSchema: input(Schema.Struct({ ref: Ref, project: ProjectParam })),
      annotations: read,
      scopeChallenge: readScope,
    },
    ({ ref, project }) =>
      run(Collections.use((collections) => collections.list).pipe(Effect.map((data) => ({ data }))), ref, project),
  );

  server.registerTool(
    "get_collection",
    {
      title: "Get collection",
      description:
        "Gets one collection by slug, including its field definitions (name, type, required, and type options). Use it before writing entries so data matches the fields.",
      inputSchema: input(Schema.Struct({ collection: CollectionSlug, ref: Ref, project: ProjectParam })),
      annotations: read,
      scopeChallenge: readScope,
    },
    ({ collection, ref, project }) =>
      run(
        Collections.use((collections) => collections.get(collection)),
        ref,
        project,
      ),
  );

  server.registerTool(
    "list_entries",
    {
      title: "List entries",
      description:
        "Lists entries of one collection, newest change first. Filter by status (draft or published). Pages hold up to 'limit' entries (default 20); pass 'nextCursor' from a page as 'cursor' to get the next one.",
      inputSchema: input(
        Schema.Struct({
          collection: CollectionSlug,
          status: Schema.optionalKey(Status),
          limit: Schema.optionalKey(Limit),
          cursor: Schema.optionalKey(Schema.String),
          ref: Ref,
          project: ProjectParam,
        }),
      ),
      annotations: read,
      scopeChallenge: readScope,
    },
    ({ collection, status, limit, cursor, ref, project }) =>
      run(
        Entries.use((entries) => entries.list(collection, { limit: limit ?? 20, cursor, status })),
        ref,
        project,
      ),
  );

  server.registerTool(
    "get_entry",
    {
      title: "Get entry",
      description: "Gets one entry, draft or published, by id, or by collection slug plus entry slug.",
      inputSchema: input(
        Schema.Struct({
          id: Schema.optionalKey(EntryId),
          collection: Schema.optionalKey(CollectionSlug),
          slug: Schema.optionalKey(Slug.annotate({ description: "Entry slug" })),
          ref: Ref,
          project: ProjectParam,
        }),
      ),
      annotations: read,
      scopeChallenge: readScope,
    },
    ({ id, collection, slug, ref, project }) =>
      run(
        Entries.use(
          (entries): Effect.Effect<Entry, NotFound | ValidationFailed> =>
            id !== undefined
              ? entries.get(id)
              : collection !== undefined && slug !== undefined
                ? entries.getBySlug(collection, slug)
                : Effect.fail(
                    new ValidationFailed({
                      message: "Invalid input",
                      issues: [{ path: "id", message: "Pass an id, or a collection and a slug" }],
                    }),
                  ),
        ),
        ref,
        project,
      ),
  );

  server.registerTool(
    "create_entry",
    {
      title: "Create entry",
      description:
        "Creates a draft entry in a collection. 'data' must match the collection's fields (see get_collection): unknown keys are rejected and required fields must be set.",
      inputSchema: input(
        Schema.Struct({ collection: CollectionSlug, ...CreateEntry.fields, ref: Ref, project: ProjectParam }),
      ),
      annotations: write,
      scopeChallenge: writeScope,
    },
    ({ collection, ref, project, ...entry }) =>
      runWrite(
        Entries.use((entries) => entries.create(collection, entry)),
        ref,
        project,
      ),
  );

  server.registerTool(
    "update_entry",
    {
      title: "Update entry",
      description:
        "Updates an entry's slug and/or data. 'data' replaces the whole data object and is validated against the collection's fields. Published entries stay published.",
      inputSchema: input(Schema.Struct({ id: EntryId, ...UpdateEntry.fields, ref: Ref, project: ProjectParam })),
      annotations: { ...write, idempotentHint: true },
      scopeChallenge: writeScope,
    },
    ({ id, ref, project, ...changes }) =>
      runWrite(
        Entries.use((entries) => entries.update(id, changes)),
        ref,
        project,
      ),
  );

  server.registerTool(
    "publish_entry",
    {
      title: "Publish entry",
      description: "Publishes an entry so the public read API serves it. Publishing a published entry keeps its date.",
      inputSchema: input(Schema.Struct({ id: EntryId, ref: Ref, project: ProjectParam })),
      annotations: { ...write, idempotentHint: true },
      scopeChallenge: writeScope,
    },
    ({ id, ref, project }) =>
      runWrite(
        Entries.use((entries) => entries.publish(id)),
        ref,
        project,
      ),
  );

  server.registerTool(
    "unpublish_entry",
    {
      title: "Unpublish entry",
      description: "Moves a published entry back to draft, hiding it from the public read API.",
      inputSchema: input(Schema.Struct({ id: EntryId, ref: Ref, project: ProjectParam })),
      annotations: { ...write, idempotentHint: true },
      scopeChallenge: writeScope,
    },
    ({ id, ref, project }) =>
      runWrite(
        Entries.use((entries) => entries.unpublish(id)),
        ref,
        project,
      ),
  );

  // Schema tools exist only for admins and owners; the Collections service refuses members either way.
  if (atLeast(role, "admin")) {
    server.registerTool(
      "create_project",
      {
        title: "Create project",
        description:
          "Creates a project: a named group of collections inside the workspace, like one site or app. Its slug is unique in the workspace and names it in the public API (/api/v1/w/<workspace>/p/<project>/entries).",
        inputSchema: input(CreateProject),
        annotations: write,
        scopeChallenge: writeScope,
      },
      (project) => runWrite(Projects.use((projects) => projects.create(project))),
    );

    server.registerTool(
      "create_collection",
      {
        title: "Create collection",
        description:
          "Creates a collection. Each field has a unique 'name', a 'type' (text with optional maxLength, markdown, number with optional integer/min/max, boolean, date as ISO 8601, reference to another collection's entry, slug), and optional 'label' and 'required'.",
        inputSchema: input(Schema.Struct({ ...CreateCollection.fields, ref: Ref, project: ProjectParam })),
        annotations: write,
        scopeChallenge: writeScope,
      },
      ({ ref, project, ...collection }) =>
        runWrite(
          Collections.use((collections) => collections.create(collection)),
          ref,
          project,
        ),
    );

    server.registerTool(
      "update_collection",
      {
        title: "Update collection",
        description:
          "Renames a collection and/or replaces its field definitions. Existing entries are not migrated; they are validated against the new fields on their next update.",
        inputSchema: input(
          Schema.Struct({ collection: CollectionSlug, ...UpdateCollection.fields, ref: Ref, project: ProjectParam }),
        ),
        annotations: { ...write, idempotentHint: true },
        scopeChallenge: writeScope,
      },
      ({ collection, ref, project, ...changes }) =>
        runWrite(
          Collections.use((collections) => collections.update(collection, changes)),
          ref,
          project,
        ),
    );
  }

  // Branch and change request tools exist only while the workspace has version control on.
  if (versionControl) {
    server.registerTool(
      "list_branches",
      {
        title: "List branches",
        description:
          "Lists the workspace's open branches. A branch holds only what changed on it and reads everything else from main; pass its name as 'ref' to the other tools to work on it. The public API serves main only.",
        inputSchema: input(Schema.Struct({})),
        annotations: read,
        scopeChallenge: readScope,
      },
      () => run(Branches.use((branches) => branches.list).pipe(Effect.map((data) => ({ data })))),
    );

    server.registerTool(
      "create_branch",
      {
        title: "Create branch",
        description:
          "Creates a branch to stage changes without touching what the public API serves. Write to it with 'ref' set to its name; a person merges it into main from the admin.",
        inputSchema: input(CreateBranch),
        annotations: write,
        scopeChallenge: writeScope,
      },
      (branch) => runWrite(Branches.use((branches) => branches.create(branch))),
    );

    server.registerTool(
      "open_change_request",
      {
        title: "Open change request",
        description:
          "Proposes merging a branch into main so a person can review the per-field diff, comment, approve and merge it in the admin. Merging is not possible through MCP.",
        inputSchema: input(OpenChangeRequest),
        annotations: write,
        scopeChallenge: writeScope,
      },
      (request) => runWrite(ChangeRequests.use((requests) => requests.open(request))),
    );
  }

  return server;
};

/**
 * The /mcp endpoint (Streamable HTTP, 2026-07-28 and legacy 2025 clients). Better Auth verifies the
 * bearer access token (signature, issuer, audience = this resource, expiry) and answers missing or bad
 * tokens with the RFC 9728 challenge; the token's workspace claim, checked against the user's
 * memberships, picks the workspace the tools act in.
 */
export const handleMcp = (env: Env, request: Request): Promise<Response> => {
  const resource = mcpResource(env);
  return requireMcpAuth(
    createAuth(env),
    async (req, claims) => {
      const workspaceId = claims[WORKSPACE_CLAIM];
      const userId = claims.sub;
      const clientId = typeof claims.azp === "string" ? claims.azp : "";
      // Access tokens are short-lived JWTs; this makes leaving a workspace or revoking the app take effect at once.
      if (
        typeof workspaceId !== "string" ||
        !userId ||
        !(await hasClientAccess(databaseFor(env), userId, clientId, workspaceId))
      ) {
        const metadata = new URL("/.well-known/oauth-protected-resource/mcp", instanceUrl(env)).href;
        return Response.json(
          { error: "invalid_token", error_description: "Access to this workspace was revoked" },
          {
            status: 401,
            headers: { "www-authenticate": `Bearer error="invalid_token", resource_metadata="${metadata}"` },
          },
        );
      }
      const authInfo: AuthInfo = {
        token: req.headers.get("authorization")?.replace(/^(Bearer|DPoP)\s+/i, "") ?? "",
        clientId,
        scopes: typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [],
        ...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
        resource: new URL(resource),
        extra: { userId, workspaceId },
      };
      const db = databaseFor(env);
      const [[settings], role] = await Promise.all([
        db
          .select({ versionControl: organization.versionControl })
          .from(organization)
          .where(eq(organization.id, workspaceId))
          .limit(1),
        memberRole(db, userId, workspaceId),
      ]);
      return createMcpHandler(() =>
        buildServer(env, workspaceId, userId, role ?? "member", settings?.versionControl === true),
      ).fetch(req, { authInfo });
    },
    { resource, challengeScopes: [McpScope.read, McpScope.write] },
  )(request);
};
