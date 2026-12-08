import { and, count, desc, eq, getTableColumns, inArray, lt, or, type SQL } from "drizzle-orm";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, NotFound, ValidationFailed, validationFailed } from "../api/errors";
import { collections, entries } from "../db/schema";
import { type Cursor, decodeCursor, toPage } from "../domain/cursor";
import { entryDataSchema, type FieldDefinition, mediaIn, referencesIn, Slug } from "../domain/fields";
import type { EntrySnapshot } from "../domain/history";
import { kindOf } from "../domain/media";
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
    ) => Effect.Effect<Entry, NotFound | Conflict | ValidationFailed>;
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
      const collectionsService = yield* Collections;
      const mediaService = yield* Media;
      const history = yield* History;
      const workspace = yield* Workspace;
      const inWorkspace = eq(entries.organizationId, workspace.id);

      const selectEntries = (where: SQL | undefined) =>
        db
          .run((d) =>
            d
              .select(entryColumns)
              .from(entries)
              .innerJoin(collections, eq(collections.id, entries.collectionId))
              .where(and(inWorkspace, where))
              .limit(1),
          )
          .pipe(Effect.orDie);

      const findOne = (where: SQL | undefined, what: string) =>
        selectEntries(where).pipe(
          Effect.flatMap(([row]) => (row ? Effect.succeed(toEntry(row)) : Effect.fail(notFound(what)))),
        );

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
          .run((d) =>
            d.batch([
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
            ]),
          )
          .pipe(Effect.map(([, [row]]) => row));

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
          const found = yield* db
            .run((d) =>
              d
                .select({ id: entries.id, collection: collections.slug })
                .from(entries)
                .innerJoin(collections, eq(collections.id, entries.collectionId))
                .where(
                  and(
                    inWorkspace,
                    inArray(
                      entries.id,
                      references.map((reference) => reference.id),
                    ),
                  ),
                ),
            )
            .pipe(Effect.orDie);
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

      const findPublished = (where: SQL | undefined, what: string) =>
        db
          .run((d) =>
            d
              .select(publishedColumns)
              .from(entries)
              .innerJoin(collections, eq(collections.id, entries.collectionId))
              .where(and(inWorkspace, eq(entries.status, "published"), where))
              .limit(1),
          )
          .pipe(
            Effect.orDie,
            Effect.flatMap(expand),
            Effect.flatMap(([entry]) => (entry ? Effect.succeed(entry) : Effect.fail(notFound(what)))),
          );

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
        );
        const [rows, [totals]] = yield* Effect.all(
          [
            db.run((d) =>
              d
                .select(entryColumns)
                .from(entries)
                .innerJoin(collections, eq(collections.id, entries.collectionId))
                .where(and(filter, after(cursor, entries.updatedAt)))
                .orderBy(desc(entries.updatedAt), desc(entries.id))
                .limit(query.limit + 1),
            ),
            db.run((d) => d.select({ total: count() }).from(entries).where(filter)),
          ],
          { concurrency: 2 },
        ).pipe(Effect.orDie);
        const page = toPage(
          rows,
          query.limit,
          cursorOf((row) => row.updatedAt),
        );
        return { data: page.data.map(toEntry), nextCursor: page.nextCursor, total: totals?.total ?? 0 };
      });

      const get = (id: string) => findOne(eq(entries.id, id), id);

      /** An entry with the collection id its commits are filed under. */
      const load = (id: string) =>
        selectEntries(eq(entries.id, id)).pipe(
          Effect.flatMap(([row]) =>
            row ? Effect.succeed({ ...toEntry(row), collectionId: row.collectionId }) : Effect.fail(notFound(id)),
          ),
        );
      type Loaded = Effect.Success<ReturnType<typeof load>>;

      const getBySlug = (collection: string, slug: string) =>
        findOne(
          and(eq(collections.slug, collection), eq(entries.slug, slug)),
          `"${slug}" in collection "${collection}"`,
        );

      const create = Effect.fn("Entries.create")(function* (slug: string, input: CreateEntry) {
        const collection = yield* collectionsService.get(slug);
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
        const [[row]] = yield* db
          .run((d) =>
            d.batch([
              d
                .insert(entries)
                .values({ id, organizationId: workspace.id, collectionId: collection.id, slug: input.slug, data })
                .returning(),
              ...recordings.map((recording) => recording(d)),
            ]),
          )
          .pipe(Effect.catchTag("UniqueViolation", slugTaken(input.slug)));
        if (!row) return yield* Effect.die(new Error("Insert returned no row"));
        return toEntry({ ...row, collection: collection.slug });
      });

      /** Writes new content to an entry and records it as one commit. */
      const write = Effect.fn("Entries.write")(function* (
        current: Loaded,
        next: { readonly slug: string; readonly data: Record<string, unknown> },
        commit: {
          readonly op: "update" | "restore";
          readonly message?: string | undefined;
          readonly sourceId?: string;
        },
      ) {
        const recordings = yield* history.record({
          kind: "entry",
          targetId: current.id,
          collectionId: current.collectionId,
          ...commit,
          before: snapshotOf(current),
          after: snapshotOf({ ...current, ...next }),
        });
        const row = yield* writeAndRead(
          current.id,
          { slug: next.slug, data: next.data, updatedAt: new Date() },
          recordings,
        ).pipe(Effect.catchTag("UniqueViolation", slugTaken(next.slug)));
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
        const [deleted] = yield* db
          .run((d) =>
            d.batch([
              d
                .delete(entries)
                .where(and(inWorkspace, eq(entries.id, id)))
                .returning({ id: entries.id }),
              ...recordings.map((recording) => recording(d)),
            ]),
          )
          .pipe(Effect.orDie);
        if (deleted.length === 0) return yield* notFound(id);
      });

      const setStatus = (status: Status) =>
        Effect.fn(`Entries.${status === "published" ? "publish" : "unpublish"}`)(function* (id: string) {
          const current = yield* load(id);
          if (current.status === status) return toPublic(current);
          const now = new Date();
          const publishedAt = status === "published" ? now : null;
          const recordings = yield* history.record({
            kind: "entry",
            targetId: id,
            collectionId: current.collectionId,
            op: status === "published" ? "publish" : "unpublish",
            before: snapshotOf(current),
            after: { ...snapshotOf(current), status, publishedAt: publishedAt?.toISOString() ?? null },
          });
          const row = yield* writeAndRead(id, { status, publishedAt, updatedAt: now }, recordings).pipe(Effect.orDie);
          if (!row) return yield* notFound(id);
          return toEntry(row);
        });

      const listPublished = Effect.fn("Entries.listPublished")(function* (
        query: PageQuery & { readonly collection?: string | undefined },
      ) {
        const cursor = query.cursor === undefined ? undefined : yield* decodeCursor(query.cursor);
        const rows = yield* db
          .run((d) =>
            d
              .select(publishedColumns)
              .from(entries)
              .innerJoin(collections, eq(collections.id, entries.collectionId))
              .where(
                and(
                  inWorkspace,
                  eq(entries.status, "published"),
                  query.collection === undefined ? undefined : eq(collections.slug, query.collection),
                  after(cursor, entries.publishedAt),
                ),
              )
              .orderBy(desc(entries.publishedAt), desc(entries.id))
              .limit(query.limit + 1),
          )
          .pipe(Effect.orDie);
        const page = toPage(
          rows,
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
        getPublished: (id) => findPublished(eq(entries.id, id), id),
        getPublishedBySlug: (collection, slug) =>
          findPublished(
            and(eq(collections.slug, collection), eq(entries.slug, slug)),
            `"${slug}" in collection "${collection}"`,
          ),
      });
    }),
  );
}
