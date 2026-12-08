import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { MediaKind, Slug } from "../../domain/fields";
import { mimeOf } from "../../domain/media";
import { Auth } from "../../services/auth";
import { Branches, BranchName, CreateBranch } from "../../services/branches";
import { ChangeRequests, Comment, MergeInput, OpenChangeRequest } from "../../services/change-requests";
import { Collections, CreateCollection, UpdateCollection } from "../../services/collections";
import { ConnectedApps } from "../../services/connected-apps";
import { CreateEntry, Entries, Status, UpdateEntry } from "../../services/entries";
import { History } from "../../services/history";
import { Media, UpdateMedia } from "../../services/media";
import { CreatePreviewToken, PreviewTokens } from "../../services/preview-tokens";
import { type AppEnv, branchCookie, handler } from "../handler";
import { PageQuery } from "./query";

const CollectionParams = Schema.Struct({ collection: Slug });
const EntryParams = Schema.Struct({ id: Schema.String });
const EntryListQuery = Schema.Struct({ ...PageQuery.fields, status: Schema.optionalKey(Status) });
const MediaParams = Schema.Struct({ id: Schema.String });
const CommitParams = Schema.Struct({ id: Schema.String });
const Restore = Schema.Struct({ commit: Schema.String });
const BranchParams = Schema.Struct({ name: BranchName });
const SwitchBranch = Schema.Struct({ name: Schema.NullOr(Schema.String) });
const TokenParams = Schema.Struct({ id: Schema.String });
const RequestParams = Schema.Struct({
  number: Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
});
const RequestListQuery = Schema.Struct({ status: Schema.optionalKey(Schema.Literals(["open", "merged", "closed"])) });

/** Sets (or, for main, clears) the cookie that picks the branch the admin works on. */
const branchResponse = (request: Request, current: { readonly id: string; readonly name: string } | null) => {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const cookie = current
    ? `${branchCookie}=${current.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}`
    : `${branchCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
  return Response.json({ current }, { headers: { "Set-Cookie": cookie, "Cache-Control": "no-store" } });
};
const MediaListQuery = Schema.Struct({
  ...PageQuery.fields,
  q: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(MediaKind),
});
const UploadQuery = Schema.Struct({ filename: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1000)) });
const DeleteMediaQuery = Schema.Struct({ force: Schema.optionalKey(Schema.Literals(["true", "false"])) });

/** Admin API: every route requires a Better Auth session. */
export const admin = new Hono<AppEnv>()
  .get(
    "/collections",
    handler({}, () => Collections.use((collections) => collections.list).pipe(Effect.map((data) => ({ data })))),
  )
  .post(
    "/collections",
    handler({ body: CreateCollection, status: 201 }, ({ body }) =>
      Collections.use((collections) => collections.create(body)),
    ),
  )
  .get(
    "/collections/:collection",
    handler({ params: CollectionParams }, ({ params }) =>
      Collections.use((collections) => collections.get(params.collection)),
    ),
  )
  .patch(
    "/collections/:collection",
    handler({ params: CollectionParams, body: UpdateCollection }, ({ params, body }) =>
      Collections.use((collections) => collections.update(params.collection, body)),
    ),
  )
  .delete(
    "/collections/:collection",
    handler({ params: CollectionParams }, ({ params }) =>
      Collections.use((collections) => collections.remove(params.collection)),
    ),
  )
  .get(
    "/collections/:collection/commits",
    handler({ params: CollectionParams, query: PageQuery }, ({ params, query }) =>
      Effect.gen(function* () {
        const collection = yield* Collections.use((collections) => collections.get(params.collection));
        return yield* History.use((history) =>
          history.list("collection", collection.id, { limit: query.limit ?? 20, cursor: query.cursor }),
        );
      }),
    ),
  )
  .post(
    "/collections/:collection/restore",
    handler({ params: CollectionParams, body: Restore }, ({ params, body }) =>
      Collections.use((collections) => collections.restore(params.collection, body.commit)),
    ),
  )
  .get(
    "/collections/:collection/entries",
    handler({ params: CollectionParams, query: EntryListQuery }, ({ params, query }) =>
      Entries.use((entries) =>
        entries.list(params.collection, { limit: query.limit ?? 20, cursor: query.cursor, status: query.status }),
      ),
    ),
  )
  .post(
    "/collections/:collection/entries",
    handler({ params: CollectionParams, body: CreateEntry, status: 201 }, ({ params, body }) =>
      Entries.use((entries) => entries.create(params.collection, body)),
    ),
  )
  .get(
    "/entries/:id",
    handler({ params: EntryParams }, ({ params }) => Entries.use((entries) => entries.get(params.id))),
  )
  .patch(
    "/entries/:id",
    handler({ params: EntryParams, body: UpdateEntry }, ({ params, body }) =>
      Entries.use((entries) => entries.update(params.id, body)),
    ),
  )
  .delete(
    "/entries/:id",
    handler({ params: EntryParams }, ({ params }) => Entries.use((entries) => entries.remove(params.id))),
  )
  .get(
    "/entries/:id/commits",
    handler({ params: EntryParams, query: PageQuery }, ({ params, query }) =>
      Effect.gen(function* () {
        const entry = yield* Entries.use((entries) => entries.get(params.id));
        return yield* History.use((history) =>
          history.list("entry", entry.id, { limit: query.limit ?? 20, cursor: query.cursor }),
        );
      }),
    ),
  )
  .post(
    "/entries/:id/restore",
    handler({ params: EntryParams, body: Restore }, ({ params, body }) =>
      Entries.use((entries) => entries.restore(params.id, body.commit)),
    ),
  )
  .get(
    "/commits/:id",
    handler({ params: CommitParams }, ({ params }) => History.use((history) => history.get(params.id))),
  )
  .post(
    "/entries/:id/publish",
    handler({ params: EntryParams }, ({ params }) => Entries.use((entries) => entries.publish(params.id))),
  )
  .post(
    "/entries/:id/unpublish",
    handler({ params: EntryParams }, ({ params }) => Entries.use((entries) => entries.unpublish(params.id))),
  )
  .get(
    "/branches",
    handler({}, () =>
      Branches.use((branches) => branches.list.pipe(Effect.map((data) => ({ data, current: branches.current })))),
    ),
  )
  .post(
    "/branches",
    handler({ body: CreateBranch, status: 201 }, ({ body }) => Branches.use((branches) => branches.create(body))),
  )
  .delete(
    "/branches/:name",
    handler({ params: BranchParams }, ({ params }) => Branches.use((branches) => branches.remove(params.name))),
  )
  .post(
    "/branch",
    handler({ body: SwitchBranch }, ({ body, request }) =>
      body.name === null || body.name === "main"
        ? Effect.succeed(branchResponse(request, null))
        : Branches.use((branches) => branches.byName(body.name ?? "")).pipe(
            Effect.map((branch) => branchResponse(request, branch)),
          ),
    ),
  )
  .get(
    "/change-requests",
    handler({ query: RequestListQuery }, ({ query }) =>
      ChangeRequests.use((requests) => requests.list(query.status ?? "open")).pipe(Effect.map((data) => ({ data }))),
    ),
  )
  .post(
    "/change-requests",
    handler({ body: OpenChangeRequest, status: 201 }, ({ body }) =>
      ChangeRequests.use((requests) => requests.open(body)),
    ),
  )
  .get(
    "/change-requests/:number",
    handler({ params: RequestParams }, ({ params }) => ChangeRequests.use((requests) => requests.get(params.number))),
  )
  .post(
    "/change-requests/:number/comments",
    handler({ params: RequestParams, body: Comment }, ({ params, body }) =>
      ChangeRequests.use((requests) => requests.comment(params.number, body.body)),
    ),
  )
  .post(
    "/change-requests/:number/approve",
    handler({ params: RequestParams }, ({ params }) =>
      ChangeRequests.use((requests) => requests.approve(params.number)),
    ),
  )
  .post(
    "/change-requests/:number/close",
    handler({ params: RequestParams }, ({ params }) =>
      ChangeRequests.use((requests) => requests.setOpen(params.number, false)),
    ),
  )
  .post(
    "/change-requests/:number/reopen",
    handler({ params: RequestParams }, ({ params }) =>
      ChangeRequests.use((requests) => requests.setOpen(params.number, true)),
    ),
  )
  .post(
    "/change-requests/:number/merge",
    handler({ params: RequestParams, body: MergeInput }, ({ params, body }) =>
      ChangeRequests.use((requests) => requests.merge(params.number, body.resolutions ?? {})),
    ),
  )
  .get(
    "/preview-tokens",
    handler({}, () => PreviewTokens.use((tokens) => tokens.list).pipe(Effect.map((data) => ({ data })))),
  )
  .post(
    "/preview-tokens",
    handler({ body: CreatePreviewToken, status: 201 }, ({ body }) =>
      PreviewTokens.use((tokens) => tokens.create(body)),
    ),
  )
  .delete(
    "/preview-tokens/:id",
    handler({ params: TokenParams }, ({ params }) => PreviewTokens.use((tokens) => tokens.revoke(params.id))),
  )
  .get(
    "/connected-apps",
    handler({}, () =>
      Effect.gen(function* () {
        const { user } = yield* Auth.use((auth) => auth.requireMember);
        return { data: yield* ConnectedApps.use((apps) => apps.list(user.id)) };
      }),
    ),
  )
  .delete(
    "/connected-apps/:clientId",
    handler({ params: Schema.Struct({ clientId: Schema.String }) }, ({ params }) =>
      Effect.gen(function* () {
        const { user } = yield* Auth.use((auth) => auth.requireMember);
        yield* ConnectedApps.use((apps) => apps.revoke(user.id, params.clientId));
      }),
    ),
  )
  .get(
    "/media",
    handler({ query: MediaListQuery }, ({ query }) =>
      Media.use((media) =>
        Effect.all(
          [media.list({ q: query.q, kind: query.kind, limit: query.limit ?? 50, cursor: query.cursor }), media.storage],
          { concurrency: 2 },
        ),
      ).pipe(Effect.map(([page, storage]) => ({ ...page, storage }))),
    ),
  )
  .post(
    "/media",
    handler({ query: UploadQuery, status: 201 }, ({ query, request }) =>
      Effect.gen(function* () {
        const { user } = yield* Auth.use((auth) => auth.requireMember);
        const length = request.headers.get("content-length");
        return yield* Media.use((media) =>
          media.upload({
            filename: query.filename,
            mime: mimeOf(query.filename, request.headers.get("content-type") ?? ""),
            size: length && /^\d+$/.test(length) ? Number(length) : undefined,
            body: request.body,
            userId: user.id,
          }),
        );
      }),
    ),
  )
  .get(
    "/media/:id",
    handler({ params: MediaParams }, ({ params }) =>
      Media.use((media) =>
        Effect.all([media.get(params.id), media.usage(params.id)], { concurrency: 2 }).pipe(
          Effect.map(([item, usage]) => ({ ...item, usage })),
        ),
      ),
    ),
  )
  .patch(
    "/media/:id",
    handler({ params: MediaParams, body: UpdateMedia }, ({ params, body }) =>
      Media.use((media) => media.update(params.id, body)),
    ),
  )
  .delete(
    "/media/:id",
    handler({ params: MediaParams, query: DeleteMediaQuery }, ({ params, query }) =>
      Media.use((media) => media.remove(params.id, { force: query.force === "true" })),
    ),
  );
