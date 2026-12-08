import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { Slug } from "../../domain/fields";
import { Auth } from "../../services/auth";
import { Collections, CreateCollection, UpdateCollection } from "../../services/collections";
import { ConnectedApps } from "../../services/connected-apps";
import { CreateEntry, Entries, Status, UpdateEntry } from "../../services/entries";
import { type AppEnv, handler } from "../handler";
import { PageQuery } from "./query";

const CollectionParams = Schema.Struct({ collection: Slug });
const EntryParams = Schema.Struct({ id: Schema.String });
const EntryListQuery = Schema.Struct({ ...PageQuery.fields, status: Schema.optionalKey(Status) });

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
  .post(
    "/entries/:id/publish",
    handler({ params: EntryParams }, ({ params }) => Entries.use((entries) => entries.publish(params.id))),
  )
  .post(
    "/entries/:id/unpublish",
    handler({ params: EntryParams }, ({ params }) => Entries.use((entries) => entries.unpublish(params.id))),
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
  );
