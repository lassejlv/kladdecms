import { and, count, desc, eq, getTableColumns, inArray, lt, or, type SQL, sql } from "drizzle-orm";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, NotFound, type PlanLimit, ValidationFailed, validationFailed } from "../api/errors";
import { dialect } from "../db/dialect";
import { branchDocs, collections, commits, entries } from "../db/schema";
import { type Cursor, decodeCursor, toPage } from "../domain/cursor";
import { entryDataSchema, type FieldDefinition, mediaIn, referencesIn, Slug } from "../domain/fields";
import type { EntrySnapshot } from "../domain/history";
import { kindOf } from "../domain/media";
import { Billing, requireEntryRoom } from "./billing";
import { Collections } from "./collections";
import { Db } from "./db";
import { History, Message, type Recording } from "./history";
import { expandedMedia, Media } from "./media";
import { Workspace } from "./workspace";

const Data = Schema.Record(Schema.String, Schema.Unknown);

export const CreateEntry = Schema.Struct({ slug: Slug, data: Data, message: Schema.optionalKey(Message) });
export type CreateEntry = typeof CreateEntry.Type;

export const UpdateEntry = Schema.Struct({
  slug: Schema.optionalKey(Slug),
  data: Schema.optionalKey(Data),
  message: Schema.optionalKey(Message),
});
export type UpdateEntry = typeof UpdateEntry.Type;

export const Status = Schema.Literals(["draft", "published"]);
export type Status = typeof Status.Type;

export interface PageQuery {
  readonly limit: number;
  readonly cursor?: string | undefined;
}

const entryColumns = { ...getTableColumns(entries), collection: collections.slug };
type EntryRow = typeof entries.$inferSelect & { readonly collection: string };
const publishedColumns = { ...entryColumns, fields: collections.fields };
type PublishedRow = EntryRow & { readonly fields: ReadonlyArray<FieldDefinition> };
export type Entry = ReturnType<typeof toEntry>;

const toEntry = (row: EntryRow) => ({
  id: row.id,
  collection: row.collection,
  slug: row.slug,
  status: row.status,
  data: row.data,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  publishedAt: row.publishedAt?.toISOString() ?? null,
});

const toPublic = ({ collectionId: _, ...entry }: Entry & { readonly collectionId: string }): Entry => entry;

const snapshotOf = (entry: Pick<Entry, "slug" | "status" | "publishedAt" | "data">): EntrySnapshot => ({
  slug: entry.slug,
  status: entry.status,
  publishedAt: entry.publishedAt,
  data: entry.data,
});

export interface Page<T> {
  readonly data: ReadonlyArray<T>;
  readonly nextCursor: string | null;
}

const notFound = (what: string) => new NotFound({ message: `Entry ${what} not found` });
const slugTaken = (slug: string) => () =>
  Effect.fail(new Conflict({ message: `An entry with slug "${slug}" already exists in this collection` }));

/** Rows strictly after the cursor in (timestamp desc, id desc) order. */
const after = (
  cursor: Cursor | undefined,
  at: typeof entries.updatedAt | typeof entries.publishedAt,
): SQL | undefined =>
  cursor ? or(lt(at, new Date(cursor.at)), and(eq(at, new Date(cursor.at)), lt(entries.id, cursor.id))) : undefined;

const cursorOf = (at: (row: EntryRow) => Date | null) => (row: EntryRow) => ({
  at: at(row)?.getTime() ?? 0,
  id: row.id,
});

export class Entries extends Context.Service<
  Entries,
  {
    readonly list: (
      collection: string,
      query: PageQuery & { readonly status?: Status | undefined },
    ) => Effect.Effect<Page<Entry> & { readonly total: number }, NotFound | ValidationFailed>;
    readonly get: (id: string) => Effect.Effect<Entry, NotFound>;
    readonly getBySlug: (collection: string, slug: string) => Effect.Effect<Entry, NotFound>;
    readonly create: (
      collection: string,
      input: CreateEntry,
    ) => Effect.Effect<Entry, NotFound | Conflict | ValidationFailed | PlanLimit>;
    readonly update: (id: string, input: UpdateEntry) => Effect.Effect<Entry, NotFound | Conflict | ValidationFailed>;
    readonly remove: (id: string) => Effect.Effect<void, NotFound>;
    readonly publish: (id: string) => Effect.Effect<Entry, NotFound>;
    readonly unpublish: (id: string) => Effect.Effect<Entry, NotFound>;
    /** Writes an earlier commit's content back as a new commit; the publish state stays as it is. */
    readonly restore: (id: string, commitId: string) => Effect.Effect<Entry, NotFound | Conflict | ValidationFailed>;
    readonly listPublished: (
      query: PageQuery & { readonly collection?: string | undefined },
    ) => Effect.Effect<Page<Entry>, ValidationFailed>;
    readonly getPublished: (id: string) => Effect.Effect<Entry, NotFound>;
    readonly getPublishedBySlug: (collection: string, slug: string) => Effect.Effect<Entry, NotFound>;
  }
>()("kladde/Entries") {
  static readonly layer = Layer.effect(
    Entries,
    Effect.gen(function* () {
      const db = yield* Db;
      const billing = yield* Billing;
      const collectionsService = yield* Collections;
      const mediaService = yield* Media;
      const history = yield* History;
      const workspace = yield* Workspace;
      const inWorkspace = eq(entries.organizationId, workspace.id);
      /** For queries joined with the entry's collection: only the current project's entries. */
      const inProject = eq(collections.projectId, workspace.project.id);

      const selectEntries = (where: SQL | undefined) =>
        db
          .run((d) =>
            d
              .select(entryColumns)
              .from(entries)
              .innerJoin(collections, eq(collections.id, entries.collectionId))
              .where(and(inWorkspace, inProject, where))
              .limit(1),
          )
          .pipe(Effect.orDie);

      /**
       * Applies a write to one entry, records its commit and reads it back with its collection slug, in
       * one batch: D1 runs a batch as a transaction, so the entry and its history never disagree.
       */
      const writeAndRead = (
        id: string,
        values: SQLiteUpdateSetSource<typeof entries>,
        recordings: ReadonlyArray<Recording>,
      ) =>
        db
          .atomic((d) => [
            d
              .update(entries)
              .set(values)
              .where(and(inWorkspace, eq(entries.id, id))),
            d
              .select(entryColumns)
              .from(entries)
              .innerJoin(collections, eq(collections.id, entries.collectionId))
              .where(and(inWorkspace, eq(entries.id, id))),
            ...recordings.map((recording) => recording(d)),
          ])
          .pipe(Effect.map(([, [row]]) => row));

      const branch = workspace.branch;
      /** On a branch: main rows the branch has its own version of (changed, created or deleted) are left out. */
      const notOverlaid = branch
        ? sql`${entries.id} not in (select ${branchDocs.targetId} from ${branchDocs} where ${branchDocs.branchId} = ${branch.id} and ${branchDocs.kind} = 'entry')`
        : undefined;

      /** The branch's own versions of entries, with the content of their head commits. */
      const overlay = (where: SQL | undefined) =>
        branch
          ? Effect.all([
              db
                .run((d) =>
                  d
                    .select({
                      id: branchDocs.targetId,
                      collectionId: branchDocs.collectionId,
                      deleted: branchDocs.deleted,
                      snapshot: commits.snapshot,
                      updatedAt: commits.updatedAt,
                      copiedAt: branchDocs.createdAt,
                      createdAt: entries.createdAt,
                    })
                    .from(branchDocs)
                    .innerJoin(commits, eq(commits.id, branchDocs.headCommitId))
                    .leftJoin(entries, eq(entries.id, branchDocs.targetId))
                    .where(and(eq(branchDocs.branchId, branch.id), eq(branchDocs.kind, "entry"), where)),
                )
                .pipe(Effect.orDie),
              collectionsService.list,
            ]).pipe(
              Effect.map(([rows, all]) =>
                rows.flatMap((row): Array<PublishedRow & { readonly deleted: boolean }> => {
                  const collection = all.find((candidate) => candidate.id === row.collectionId);
                  if (!collection) return [];
                  const snapshot = row.snapshot as unknown as EntrySnapshot;
                  return [
                    {
                      id: row.id,
                      organizationId: workspace.id,
                      collectionId: collection.id,
                      collection: collection.slug,
                      fields: collection.fields,
                      slug: snapshot.slug,
                      status: snapshot.status,
                      data: snapshot.data,
                      publishedAt: snapshot.publishedAt ? new Date(snapshot.publishedAt) : null,
                      createdAt: row.createdAt ?? row.copiedAt,
                      updatedAt: row.updatedAt,
                      deleted: row.deleted,
                    },
                  ];
                }),
              ),
            )
          : Effect.succeed([]);

      /** Collection fields as the branch sees them, for rows read from main. */
      const withBranchFields = <R extends PublishedRow>(rows: ReadonlyArray<R>) =>
        branch
          ? collectionsService.list.pipe(
              Effect.map((all) =>
                rows.map((row) => ({
                  ...row,
                  fields: all.find((collection) => collection.id === row.collectionId)?.fields ?? row.fields,
                })),
              ),
            )
          : Effect.succeed(rows);

      /** The ids among `ids` that are entries here, with their collection slugs. */
      const existing = (ids: ReadonlyArray<string>) =>
        Effect.all([
          db
            .run((d) =>
              d
                .select({ id: entries.id, collection: collections.slug })
                .from(entries)
                .innerJoin(collections, eq(collections.id, entries.collectionId))
                .where(and(inWorkspace, inProject, inArray(entries.id, [...ids]), notOverlaid)),
            )
            .pipe(Effect.orDie),
          overlay(inArray(branchDocs.targetId, [...ids])),
        ]).pipe(
          Effect.map(([main, own]) => [
            ...main,
            ...own.filter((row) => !row.deleted).map((row) => ({ id: row.id, collection: row.collection })),
          ]),
        );

      /** The entry with this slug in a collection, as the branch sees it. */
      const findBySlug = (collectionId: string, slug: string) =>
        Effect.all([
          overlay(and(eq(branchDocs.collectionId, collectionId), eq(dialect.jsonText(commits.snapshot, "slug"), slug))),
          selectEntries(and(eq(entries.collectionId, collectionId), eq(entries.slug, slug), notOverlaid)),
        ]).pipe(Effect.map(([own, [main]]) => own.find((row) => !row.deleted) ?? main));

      /** Fails with Conflict when another entry in the collection has this slug (main's unique index can't see a branch). */
      const slugFree = (collectionId: string, slug: string, id: string) =>
        findBySlug(collectionId, slug).pipe(
          Effect.flatMap((row) => (row && row.id !== id ? slugTaken(slug)() : Effect.void)),
        );

      /** Validates data against the collection's fields and checks that references point at existing entries. */
      const validateData = Effect.fn("Entries.validateData")(function* (
        fields: ReadonlyArray<FieldDefinition>,
        input: Record<string, unknown>,
      ) {
        const data = yield* Schema.decodeUnknownEffect(entryDataSchema(fields))(input, {
          errors: "all",
          onExcessProperty: "error",
        }).pipe(Effect.mapError(validationFailed("data")));
        const references = referencesIn(fields, data);
        if (references.length > 0) {
          const found = yield* existing(references.map((reference) => reference.id));
          const issues = references
            .filter(
              (reference) => !found.some((row) => row.id === reference.id && row.collection === reference.collection),
            )
            .map((reference) => ({
              path: `data.${reference.field}`,
              message: `Expected the id of an entry in collection "${reference.collection}"`,
            }));
          if (issues.length > 0) return yield* new ValidationFailed({ message: "Invalid data", issues });
        }
        const files = mediaIn(fields, data);
        if (files.length > 0) {
          const found = yield* mediaService.findMany(files.map((file) => file.id));
          const issues = files.flatMap((file) => {
            const item = found.find((candidate) => candidate.id === file.id);
            if (!item)
              return [{ path: `data.${file.field}`, message: "Expected the id of a file in the media library" }];
            if (file.accept && kindOf(item.mime) !== file.accept) {
              return [
                { path: `data.${file.field}`, message: `Expected a file of kind ${file.accept}, got ${item.mime}` },
              ];
            }
            return [];
          });
          if (issues.length > 0) return yield* new ValidationFailed({ message: "Invalid data", issues });
        }
        return data;
      });

      /** Published entries as the public API shows them: media field ids become { id, url, mime, … } or null. */
      const expand = (rows: ReadonlyArray<PublishedRow>) =>
        Effect.gen(function* () {
          const ids = rows.flatMap((row) => mediaIn(row.fields, row.data).map((file) => file.id));
          const items = yield* mediaService.findMany(ids);
          const byId = new Map(items.map((item) => [item.id, expandedMedia(item)]));
          return rows.map((row) => {
            const entry = toEntry(row);
            const media = row.fields.filter((field) => field.type === "media" && field.name in row.data);
            if (media.length === 0) return entry;
            const data = { ...entry.data };
            for (const field of media) {
              const value = data[field.name];
              data[field.name] = typeof value === "string" ? (byId.get(value) ?? null) : null;
            }
            return { ...entry, data };
          });
        });

      /** Rows ordered (timestamp desc, id desc), as the SQL keyset queries order them. */
      const newestFirst = (at: (row: EntryRow) => Date | null) => (a: EntryRow, b: EntryRow) =>
        (at(b)?.getTime() ?? 0) - (at(a)?.getTime() ?? 0) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
      const pastCursor = (cursor: Cursor | undefined, at: (row: EntryRow) => Date | null) => (row: EntryRow) => {
        if (!cursor) return true;
        const time = at(row)?.getTime() ?? 0;
        return time < cursor.at || (time === cursor.at && row.id < cursor.id);
      };

      const findPublished = Effect.fn("Entries.findPublished")(function* (
        where: SQL | undefined,
        own: SQL | undefined,
        matches: (row: EntryRow) => boolean,
        what: string,
      ) {
        const [mine] = (yield* overlay(own)).filter((row) => !row.deleted && matches(row));
        if (mine) {
          const [entry] = mine.status === "published" ? yield* expand([mine]) : [];
          return entry ? entry : yield* Effect.fail(notFound(what));
        }
        const rows = yield* db
          .run((d) =>
            d
              .select(publishedColumns)
              .from(entries)
              .innerJoin(collections, eq(collections.id, entries.collectionId))
              .where(and(inWorkspace, inProject, eq(entries.status, "published"), where, notOverlaid))
              .limit(1),
          )
          .pipe(Effect.orDie, Effect.flatMap(withBranchFields));
        const [entry] = yield* expand(rows);
        return entry ? entry : yield* Effect.fail(notFound(what));
      });

      const list = Effect.fn("Entries.list")(function* (
        slug: string,
        query: PageQuery & { readonly status?: Status | undefined },
      ) {
        const collection = yield* collectionsService.get(slug);
        const cursor = query.cursor === undefined ? undefined : yield* decodeCursor(query.cursor);
        const filter = and(
          inWorkspace,
          eq(entries.collectionId, collection.id),
          query.status ? eq(entries.status, query.status) : undefined,
          notOverlaid,
        );
        const [rows, [totals], own] = yield* Effect.all(
          [
            db
              .run((d) =>
                d
                  .select(entryColumns)
                  .from(entries)
                  .innerJoin(collections, eq(collections.id, entries.collectionId))
                  .where(and(filter, after(cursor, entries.updatedAt)))
                  .orderBy(desc(entries.updatedAt), desc(entries.id))
                  .limit(query.limit + 1),
              )
              .pipe(Effect.orDie),
            db.run((d) => d.select({ total: count() }).from(entries).where(filter)).pipe(Effect.orDie),
            overlay(eq(branchDocs.collectionId, collection.id)),
          ],
          { concurrency: 3 },
        );
        const mine = own.filter((row) => !row.deleted && (!query.status || row.status === query.status));
        const merged = branch
          ? [...rows, ...mine.filter(pastCursor(cursor, (row) => row.updatedAt))]
              .sort(newestFirst((row) => row.updatedAt))
              .slice(0, query.limit + 1)
          : rows;
        const page = toPage(
          merged,
          query.limit,
          cursorOf((row) => row.updatedAt),
        );
        return { data: page.data.map(toEntry), nextCursor: page.nextCursor, total: (totals?.total ?? 0) + mine.length };
      });

      /** An entry as this branch sees it, with the collection id its commits are filed under. */
      const load = Effect.fn("Entries.load")(function* (id: string) {
        const [mine] = yield* overlay(eq(branchDocs.targetId, id));
        const row = mine ?? (yield* selectEntries(eq(entries.id, id)))[0];
        if (!row || (mine?.deleted ?? false)) return yield* Effect.fail(notFound(id));
        return { ...toEntry(row), collectionId: row.collectionId };
      });
      type Loaded = Effect.Success<ReturnType<typeof load>>;

      const get = (id: string) => load(id).pipe(Effect.map(toPublic));

      const getBySlug = Effect.fn("Entries.getBySlug")(function* (collection: string, slug: string) {
        const what = `"${slug}" in collection "${collection}"`;
        const { id } = yield* collectionsService.get(collection).pipe(Effect.mapError(() => notFound(what)));
        const row = yield* findBySlug(id, slug);
        return row ? toEntry(row) : yield* Effect.fail(notFound(what));
      });

      const create = Effect.fn("Entries.create")(function* (slug: string, input: CreateEntry) {
        const collection = yield* collectionsService.get(slug);
        yield* requireEntryRoom(billing, db, workspace.id);
        const data = yield* validateData(collection.fields, input.data);
        const id = crypto.randomUUID();
        const recordings = yield* history.record({
          kind: "entry",
          targetId: id,
          collectionId: collection.id,
          op: "create",
          message: input.message,
          before: undefined,
          after: { slug: input.slug, status: "draft", publishedAt: null, data },
        });
        if (branch) {
          yield* slugFree(collection.id, input.slug, id);
          yield* history.run(recordings);
          const now = new Date();
          return toEntry({
            id,
            organizationId: workspace.id,
            collectionId: collection.id,
            collection: collection.slug,
            slug: input.slug,
            data,
            status: "draft",
            publishedAt: null,
            createdAt: now,
            updatedAt: now,
          });
        }
        const [[row]] = yield* db
          .atomic((d) => [
            d
              .insert(entries)
              .values({ id, organizationId: workspace.id, collectionId: collection.id, slug: input.slug, data })
              .returning(),
            ...recordings.map((recording) => recording(d)),
          ])
          .pipe(Effect.catchTag("UniqueViolation", slugTaken(input.slug)));
        if (!row) return yield* Effect.die(new Error("Insert returned no row"));
        return toEntry({ ...row, collection: collection.slug });
      });

      /**
       * Writes a new version of an entry and records it as one commit. On main the row and the commit
       * go in one batch; on a branch the commit and the overlay row are the whole write.
       */
      const write = Effect.fn("Entries.write")(function* (
        current: Loaded,
        next: Partial<EntrySnapshot>,
        commit: {
          readonly op: "update" | "restore" | "publish" | "unpublish";
          readonly message?: string | undefined;
          readonly sourceId?: string;
        },
      ) {
        const after = { ...snapshotOf(current), ...next };
        const recordings = yield* history.record({
          kind: "entry",
          targetId: current.id,
          collectionId: current.collectionId,
          ...commit,
          before: snapshotOf(current),
          after,
        });
        const now = new Date();
        if (branch) {
          if (after.slug !== current.slug) yield* slugFree(current.collectionId, after.slug, current.id);
          yield* history.run(recordings);
          return toPublic({ ...current, ...after, updatedAt: now.toISOString() });
        }
        const row = yield* writeAndRead(
          current.id,
          commit.op === "publish" || commit.op === "unpublish"
            ? {
                status: after.status,
                publishedAt: after.publishedAt ? new Date(after.publishedAt) : null,
                updatedAt: now,
              }
            : { slug: after.slug, data: after.data, updatedAt: now },
          recordings,
        ).pipe(Effect.catchTag("UniqueViolation", slugTaken(after.slug)));
        if (!row) return yield* notFound(current.id);
        return toEntry(row);
      });

      const update = Effect.fn("Entries.update")(function* (id: string, input: UpdateEntry) {
        const current = yield* load(id);
        const data =
          input.data === undefined
            ? current.data
            : yield* validateData((yield* collectionsService.get(current.collection)).fields, input.data);
        return yield* write(
          current,
          { slug: input.slug ?? current.slug, data },
          { op: "update", message: input.message },
        );
      });

      const restore = Effect.fn("Entries.restore")(function* (id: string, commitId: string) {
        const current = yield* load(id);
        const commit = yield* history.get(commitId);
        if (commit.kind !== "entry" || commit.targetId !== id) {
          return yield* new NotFound({ message: `Commit ${commitId} not found for entry ${id}` });
        }
        const snapshot = commit.snapshot as EntrySnapshot;
        const { fields } = yield* collectionsService.get(current.collection);
        const known = Object.fromEntries(
          Object.entries(snapshot.data).filter(([name]) => fields.some((field) => field.name === name)),
        );
        const data = yield* validateData(fields, known);
        return yield* write(current, { slug: snapshot.slug, data }, { op: "restore", sourceId: commit.id });
      });

      const remove = Effect.fn("Entries.remove")(function* (id: string) {
        const current = yield* load(id);
        const recordings = yield* history.record({
          kind: "entry",
          targetId: id,
          collectionId: current.collectionId,
          op: "delete",
          before: snapshotOf(current),
          after: snapshotOf(current),
        });
        if (branch) return yield* history.run(recordings);
        const [deleted] = yield* db
          .atomic((d) => [
            d
              .delete(entries)
              .where(and(inWorkspace, eq(entries.id, id)))
              .returning({ id: entries.id }),
            ...recordings.map((recording) => recording(d)),
          ])
          .pipe(Effect.orDie);
        if (deleted.length === 0) return yield* notFound(id);
      });

      const setStatus = (status: Status) =>
        Effect.fn(`Entries.${status === "published" ? "publish" : "unpublish"}`)(function* (id: string) {
          const current = yield* load(id);
          if (current.status === status) return toPublic(current);
          return yield* write(
            current,
            { status, publishedAt: status === "published" ? new Date().toISOString() : null },
            { op: status === "published" ? "publish" : "unpublish" },
          ).pipe(Effect.catchTag("Conflict", Effect.die));
        });

      const listPublished = Effect.fn("Entries.listPublished")(function* (
        query: PageQuery & { readonly collection?: string | undefined },
      ) {
        const cursor = query.cursor === undefined ? undefined : yield* decodeCursor(query.cursor);
        const [rows, own] = yield* Effect.all([
          db
            .run((d) =>
              d
                .select(publishedColumns)
                .from(entries)
                .innerJoin(collections, eq(collections.id, entries.collectionId))
                .where(
                  and(
                    inWorkspace,
                    inProject,
                    eq(entries.status, "published"),
                    query.collection === undefined ? undefined : eq(collections.slug, query.collection),
                    after(cursor, entries.publishedAt),
                    notOverlaid,
                  ),
                )
                .orderBy(desc(entries.publishedAt), desc(entries.id))
                .limit(query.limit + 1),
            )
            .pipe(Effect.orDie, Effect.flatMap(withBranchFields)),
          overlay(undefined),
        ]);
        const merged = branch
          ? [
              ...rows,
              ...own.filter(
                (row) =>
                  !row.deleted &&
                  row.status === "published" &&
                  (query.collection === undefined || row.collection === query.collection) &&
                  pastCursor(cursor, (entry) => entry.publishedAt)(row),
              ),
            ]
              .sort(newestFirst((row) => row.publishedAt))
              .slice(0, query.limit + 1)
          : rows;
        const page = toPage(
          merged,
          query.limit,
          cursorOf((row) => row.publishedAt),
        );
        return { data: yield* expand(page.data), nextCursor: page.nextCursor };
      });

      return Entries.of({
        list,
        get,
        getBySlug,
        create,
        update,
        remove,
        publish: setStatus("published"),
        unpublish: setStatus("draft"),
        restore,
        listPublished,
        getPublished: (id) => findPublished(eq(entries.id, id), eq(branchDocs.targetId, id), () => true, id),
        getPublishedBySlug: (collection, slug) =>
          findPublished(
            and(eq(collections.slug, collection), eq(entries.slug, slug)),
            eq(dialect.jsonText(commits.snapshot, "slug"), slug),
            (row) => row.collection === collection,
            `"${slug}" in collection "${collection}"`,
          ),
      });
    }),
  );
}
