import { and, asc, count, eq, getTableColumns } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, NotFound } from "../api/errors";
import { collections, entries } from "../db/schema";
import { FieldDefinitions, Slug } from "../domain/fields";
import { Db } from "./db";
import { Workspace } from "./workspace";

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));

export const CreateCollection = Schema.Struct({ slug: Slug, name: Name, fields: FieldDefinitions });
export type CreateCollection = typeof CreateCollection.Type;

export const UpdateCollection = Schema.Struct({
  name: Schema.optionalKey(Name),
  fields: Schema.optionalKey(FieldDefinitions),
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
  }
>()("kladde/Collections") {
  static readonly layer = Layer.effect(
    Collections,
    Effect.gen(function* () {
      const db = yield* Db;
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
        const [row] = yield* db
          .run((d) =>
            d
              .insert(collections)
              .values({ id: crypto.randomUUID(), organizationId: workspace.id, ...input })
              .returning(),
          )
          .pipe(Effect.catchTag("UniqueViolation", slugTaken(input.slug)));
        if (!row) return yield* Effect.die(new Error("Insert returned no row"));
        return toCollection(row);
      });

      const update = Effect.fn("Collections.update")(function* (slug: string, input: UpdateCollection) {
        const [row] = yield* orDie(
          db.run((d) =>
            d
              .update(collections)
              .set({ ...input, updatedAt: new Date() })
              .where(bySlug(slug))
              .returning(),
          ),
        );
        if (!row) return yield* notFound(slug);
        return toCollection(row);
      });

      const remove = Effect.fn("Collections.remove")(function* (slug: string) {
        const deleted = yield* orDie(
          db.run((d) => d.delete(collections).where(bySlug(slug)).returning({ id: collections.id })),
        );
        if (deleted.length === 0) return yield* notFound(slug);
      });

      return Collections.of({ list, get, create, update, remove });
    }),
  );
}
