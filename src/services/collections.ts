import { and, asc, count, eq, getTableColumns, sql } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, type Forbidden, NotFound } from "../api/errors";
import { branchDocs, collections, commits, entries } from "../db/schema";
import { FieldDefinitions, Slug } from "../domain/fields";
import type { CollectionSnapshot } from "../domain/history";
import { Db } from "./db";
import { History, Message } from "./history";
import { requireRole, Workspace } from "./workspace";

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
  projectId: row.projectId,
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
  project: collection.projectId,
});

const notFound = (slug: string) => new NotFound({ message: `Collection "${slug}" not found` });
const slugTaken = (slug: string) => () => Effect.fail(new Conflict({ message: `Collection "${slug}" already exists` }));

export class Collections extends Context.Service<
  Collections,
  {
    readonly list: Effect.Effect<ReadonlyArray<Collection & { readonly entryCount: number }>>;
    readonly get: (slug: string) => Effect.Effect<Collection, NotFound>;
    /** Schema changes (create, update, remove, restore) take an admin or owner. */
    readonly create: (input: CreateCollection) => Effect.Effect<Collection, Conflict | Forbidden>;
    readonly update: (slug: string, input: UpdateCollection) => Effect.Effect<Collection, NotFound | Forbidden>;
    readonly remove: (slug: string) => Effect.Effect<void, NotFound | Conflict | Forbidden>;
    /** Writes an earlier commit's name and fields back as a new commit. */
    readonly restore: (slug: string, commitId: string) => Effect.Effect<Collection, NotFound | Forbidden>;
  }
>()("kladde/Collections") {
  static readonly layer = Layer.effect(
    Collections,
    Effect.gen(function* () {
      const db = yield* Db;
      const history = yield* History;
      const workspace = yield* Workspace;
      const project = workspace.project;
      const inWorkspace = and(eq(collections.organizationId, workspace.id), eq(collections.projectId, project.id));
      const bySlug = (slug: string) => and(inWorkspace, eq(collections.slug, slug));
      const orDie = <A>(effect: Effect.Effect<A, unknown>) => Effect.orDie(effect);
      const schemaAccess = requireRole(workspace, "admin", "Only workspace admins and owners can change collections");

      const branch = workspace.branch;

      /** The branch's own versions of collections, from their head commits. */
      const overlay = branch
        ? db
            .run((d) =>
              d
                .select({
                  id: branchDocs.targetId,
                  snapshot: commits.snapshot,
                  updatedAt: commits.updatedAt,
                  copiedAt: branchDocs.createdAt,
                  createdAt: collections.createdAt,
                  projectId: collections.projectId,
                })
                .from(branchDocs)
                .innerJoin(commits, eq(commits.id, branchDocs.headCommitId))
                .leftJoin(collections, eq(collections.id, branchDocs.targetId))
                .where(and(eq(branchDocs.branchId, branch.id), eq(branchDocs.kind, "collection"))),
            )
            .pipe(
              orDie,
              Effect.map((rows) =>
                rows.flatMap((row) => {
                  const snapshot = row.snapshot as unknown as CollectionSnapshot;
                  // Main's row knows the project; a collection the branch created carries it in its snapshot.
                  const projectId = row.projectId ?? snapshot.project;
                  if (projectId ? projectId !== project.id : !project.isDefault) return [];
                  return [
                    toCollection({
                      id: row.id,
                      organizationId: workspace.id,
                      projectId: project.id,
                      slug: snapshot.slug,
                      name: snapshot.name,
                      fields: snapshot.fields,
                      createdAt: row.createdAt ?? row.copiedAt,
                      updatedAt: row.updatedAt,
                    }),
                  ];
                }),
              ),
            )
        : Effect.succeed([]);

      /** Per collection, entries the branch added minus entries it deleted. */
      const entryDelta = branch
        ? db
            .run((d) =>
              d
                .select({
                  collectionId: branchDocs.collectionId,
                  delta:
                    sql<number>`sum(case when ${branchDocs.baseCommitId} is null and not ${branchDocs.deleted} then 1 when ${branchDocs.baseCommitId} is not null and ${branchDocs.deleted} then -1 else 0 end)`.mapWith(
                      Number,
                    ),
                })
                .from(branchDocs)
                .where(and(eq(branchDocs.branchId, branch.id), eq(branchDocs.kind, "entry")))
                .groupBy(branchDocs.collectionId),
            )
            .pipe(orDie)
        : Effect.succeed([]);

      const mainList = db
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

      const list = branch
        ? Effect.all([mainList, overlay, entryDelta]).pipe(
            Effect.map(([main, own, deltas]) => {
              const countOf = (id: string, base: number) =>
                base + Number(deltas.find((delta) => delta.collectionId === id)?.delta ?? 0);
              const merged = [
                ...main.map((row) => ({
                  ...(own.find((mine) => mine.id === row.id) ?? row),
                  entryCount: row.entryCount,
                })),
                ...own
                  .filter((mine) => !main.some((row) => row.id === mine.id))
                  .map((mine) => ({ ...mine, entryCount: 0 })),
              ];
              return merged
                .map((row) => ({ ...row, entryCount: countOf(row.id, row.entryCount) }))
                .sort((a, b) => a.name.localeCompare(b.name));
            }),
          )
        : mainList;

      const get = Effect.fn("Collections.get")(function* (slug: string) {
        const mine = (yield* overlay).find((row) => row.slug === slug);
        if (mine) return mine;
        const row = yield* orDie(db.run((d) => d.query.collections.findFirst({ where: bySlug(slug) })));
        if (!row) return yield* notFound(slug);
        return toCollection(row);
      });

      const create = Effect.fn("Collections.create")(function* (input: CreateCollection) {
        yield* schemaAccess;
        const id = crypto.randomUUID();
        const recordings = yield* history.record({
          kind: "collection",
          targetId: id,
          op: "create",
          before: undefined,
          after: { slug: input.slug, name: input.name, fields: input.fields, project: project.id },
        });
        if (branch) {
          const taken = yield* get(input.slug).pipe(
            Effect.as(true),
            Effect.catchTag("NotFound", () => Effect.succeed(false)),
          );
          if (taken) return yield* slugTaken(input.slug)();
          yield* history.run(recordings);
          const now = new Date();
          return toCollection({
            id,
            organizationId: workspace.id,
            projectId: project.id,
            ...input,
            createdAt: now,
            updatedAt: now,
          });
        }
        const [[row]] = yield* db
          .atomic((d) => [
            d
              .insert(collections)
              .values({ id, organizationId: workspace.id, projectId: project.id, ...input })
              .returning(),
            ...recordings.map((recording) => recording(d)),
          ])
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
        if (branch) {
          yield* history.run(recordings);
          return { ...current, ...next, updatedAt: new Date().toISOString() };
        }
        const [[row]] = yield* orDie(
          db.atomic((d) => [
            d
              .update(collections)
              .set({ ...next, updatedAt: new Date() })
              .where(and(inWorkspace, eq(collections.id, current.id)))
              .returning(),
            ...recordings.map((recording) => recording(d)),
          ]),
        );
        if (!row) return yield* notFound(current.slug);
        return toCollection(row);
      });

      const update = Effect.fn("Collections.update")(function* (slug: string, input: UpdateCollection) {
        yield* schemaAccess;
        const current = yield* get(slug);
        return yield* write(
          current,
          { name: input.name ?? current.name, fields: input.fields ?? current.fields },
          { op: "update", message: input.message },
        );
      });

      const restore = Effect.fn("Collections.restore")(function* (slug: string, commitId: string) {
        yield* schemaAccess;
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
        yield* schemaAccess;
        if (branch) {
          return yield* new Conflict({
            message: "Collections can only be deleted on main. Switch to main to delete it.",
          });
        }
        const current = yield* get(slug);
        const recordings = yield* history.record({
          kind: "collection",
          targetId: current.id,
          op: "delete",
          before: snapshotOf(current),
          after: snapshotOf(current),
        });
        yield* orDie(
          db.atomic((d) => [
            d.delete(collections).where(and(inWorkspace, eq(collections.id, current.id))),
            ...recordings.map((recording) => recording(d)),
          ]),
        );
      });

      return Collections.of({ list, get, create, update, remove, restore });
    }),
  );
}
