import { and, asc, count, eq, getTableColumns } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, NotFound } from "../api/errors";
import { collections, entries } from "../db/schema";
import { FieldDefinitions, Slug } from "../domain/fields";
import type { CollectionSnapshot } from "../domain/history";
import { Db } from "./db";
import { History, Message } from "./history";
import { Workspace } from "./workspace";

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));

export const CreateCollection = Schema.Struct({ slug: Slug, name: Name, fields: FieldDefinitions });
export type CreateCollection = typeof CreateCollection.Type;

export const UpdateCollection = Schema.Struct({
  name: Schema.optionalKey(Name),
  fields: Schema.optionalKey(FieldDefinitions),
  message: Schema.optionalKey(Message),
});
export type UpdateCollection = typeof UpdateCollection.Type;

type CollectionRow = typeof collections.$inferSelect;
export type Collection = ReturnType<typeof toCollection>;

const toCollection = (row: CollectionRow) => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  fields: row.fields,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const snapshotOf = (collection: Collection): CollectionSnapshot => ({
  slug: collection.slug,
  name: collection.name,
  fields: collection.fields,
});

const notFound = (slug: string) => new NotFound({ message: `Collection "${slug}" not found` });
const slugTaken = (slug: string) => () => Effect.fail(new Conflict({ message: `Collection "${slug}" already exists` }));

export class Collections extends Context.Service<
  Collections,
  {
    readonly list: Effect.Effect<ReadonlyArray<Collection & { readonly entryCount: number }>>;
    readonly get: (slug: string) => Effect.Effect<Collection, NotFound>;
    readonly create: (input: CreateCollection) => Effect.Effect<Collection, Conflict>;
    readonly update: (slug: string, input: UpdateCollection) => Effect.Effect<Collection, NotFound>;
    readonly remove: (slug: string) => Effect.Effect<void, NotFound>;
    /** Writes an earlier commit's name and fields back as a new commit. */
    readonly restore: (slug: string, commitId: string) => Effect.Effect<Collection, NotFound>;
  }
>()("kladde/Collections") {
  static readonly layer = Layer.effect(
    Collections,
    Effect.gen(function* () {
      const db = yield* Db;
      const history = yield* History;
      const workspace = yield* Workspace;
      const inWorkspace = eq(collections.organizationId, workspace.id);
      const bySlug = (slug: string) => and(inWorkspace, eq(collections.slug, slug));
      const orDie = <A>(effect: Effect.Effect<A, unknown>) => Effect.orDie(effect);

      const list = db
        .run((d) =>
          d
            .select({ ...getTableColumns(collections), entryCount: count(entries.id) })
            .from(collections)
            .leftJoin(entries, eq(entries.collectionId, collections.id))
            .where(inWorkspace)
            .groupBy(collections.id)
            .orderBy(asc(collections.name)),
        )
        .pipe(
          orDie,
          Effect.map((rows) => rows.map((row) => ({ ...toCollection(row), entryCount: row.entryCount }))),
        );

      const get = Effect.fn("Collections.get")(function* (slug: string) {
        const row = yield* orDie(db.run((d) => d.query.collections.findFirst({ where: bySlug(slug) })));
        if (!row) return yield* notFound(slug);
        return toCollection(row);
      });

      const create = Effect.fn("Collections.create")(function* (input: CreateCollection) {
        const id = crypto.randomUUID();
        const recordings = yield* history.record({
          kind: "collection",
          targetId: id,
          op: "create",
          before: undefined,
          after: { slug: input.slug, name: input.name, fields: input.fields },
        });
        const [[row]] = yield* db
          .run((d) =>
            d.batch([
              d
                .insert(collections)
                .values({ id, organizationId: workspace.id, ...input })
                .returning(),
              ...recordings.map((recording) => recording(d)),
            ]),
          )
          .pipe(Effect.catchTag("UniqueViolation", slugTaken(input.slug)));
        if (!row) return yield* Effect.die(new Error("Insert returned no row"));
        return toCollection(row);
      });

      /** Writes a new name and fields and records them as one commit, in one batch. */
      const write = Effect.fn("Collections.write")(function* (
        current: Collection,
        next: { readonly name: string; readonly fields: Collection["fields"] },
        commit: {
          readonly op: "update" | "restore";
          readonly message?: string | undefined;
          readonly sourceId?: string;
        },
      ) {
        const recordings = yield* history.record({
          kind: "collection",
          targetId: current.id,
          ...commit,
          before: snapshotOf(current),
          after: { ...snapshotOf(current), ...next },
        });
        const [[row]] = yield* orDie(
          db.run((d) =>
            d.batch([
              d
                .update(collections)
                .set({ ...next, updatedAt: new Date() })
                .where(and(inWorkspace, eq(collections.id, current.id)))
                .returning(),
              ...recordings.map((recording) => recording(d)),
            ]),
          ),
        );
        if (!row) return yield* notFound(current.slug);
        return toCollection(row);
      });

      const update = Effect.fn("Collections.update")(function* (slug: string, input: UpdateCollection) {
        const current = yield* get(slug);
        return yield* write(
          current,
          { name: input.name ?? current.name, fields: input.fields ?? current.fields },
          { op: "update", message: input.message },
        );
      });

      const restore = Effect.fn("Collections.restore")(function* (slug: string, commitId: string) {
        const current = yield* get(slug);
        const commit = yield* history.get(commitId);
        if (commit.kind !== "collection" || commit.targetId !== current.id) {
          return yield* new NotFound({ message: `Commit ${commitId} not found for collection "${slug}"` });
        }
        const snapshot = commit.snapshot as CollectionSnapshot;
        return yield* write(
          current,
          { name: snapshot.name, fields: snapshot.fields },
          { op: "restore", sourceId: commit.id },
        );
      });

      const remove = Effect.fn("Collections.remove")(function* (slug: string) {
        const current = yield* get(slug);
        const recordings = yield* history.record({
          kind: "collection",
          targetId: current.id,
          op: "delete",
          before: snapshotOf(current),
          after: snapshotOf(current),
        });
        yield* orDie(
          db.run((d) =>
            d.batch([
              d.delete(collections).where(and(inWorkspace, eq(collections.id, current.id))),
              ...recordings.map((recording) => recording(d)),
            ]),
          ),
        );
      });

      return Collections.of({ list, get, create, update, remove, restore });
    }),
  );
}
