import { and, count, desc, eq, inArray, lt, or, type SQL, sum } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import {
  Conflict,
  NotFound,
  PlanLimit,
  QuotaExceeded,
  TooLarge,
  UnsupportedType,
  ValidationFailed,
} from "../api/errors";
import { dialect } from "../db/dialect";
import { collections, customDomains, entries, media, organization } from "../db/schema";
import { decodeCursor, toPage } from "../domain/cursor";
import type { FieldDefinition, MediaKind } from "../domain/fields";
import { displayFilename, formatBytes, inspect, kindOf, mediaTypes, safeFilename } from "../domain/media";
import { mediaPath, mediaUrl, type PublicSite } from "../domain/public-url";
import { Billing, planLimitMessage } from "./billing";
import { Db } from "./db";
import { edgeCache, Storage } from "./storage";
import { Workspace } from "./workspace";

export const UpdateMedia = Schema.Struct({
  alt: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1000))),
});
export type UpdateMedia = typeof UpdateMedia.Type;

type MediaRow = typeof media.$inferSelect;
export type MediaItem = ReturnType<ReturnType<typeof toMedia>>;

/** The safe filename a file is stored and served under: the last segment of its R2 key. */
const fileOf = (row: Pick<MediaRow, "key">) => row.key.slice(row.key.lastIndexOf("/") + 1);

const toMedia = (site: PublicSite) => (row: MediaRow) => ({
  id: row.id,
  filename: row.filename,
  mime: row.mime,
  size: row.size,
  width: row.width,
  height: row.height,
  alt: row.alt,
  /** The project it was uploaded in; null when that project is gone. */
  projectId: row.projectId,
  url: mediaUrl(site, row.id, fileOf(row)),
  createdAt: row.createdAt.toISOString(),
});

/** How a media field value appears in the public API. */
export const expandedMedia = (item: MediaItem) => ({
  id: item.id,
  url: item.url,
  filename: item.filename,
  mime: item.mime,
  size: item.size,
  width: item.width,
  height: item.height,
  alt: item.alt,
});

/** An entry that points at a file from one or more media fields. */
export interface MediaUsage {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly status: "draft" | "published";
  readonly collection: string;
  readonly collectionName: string;
  /** The entry's project, so the admin can open it there. */
  readonly projectId: string;
  readonly fields: ReadonlyArray<string>;
}

export interface Upload {
  readonly filename: string;
  readonly mime: string;
  /** The request's Content-Length; the body must be exactly this long. */
  readonly size: number | undefined;
  readonly body: ReadableStream<Uint8Array> | null;
  readonly userId: string;
}

const headBytes = 256 * 1024;

/** Streams a body into R2 at a fixed length, keeping its first bytes to check the type and read dimensions. */
const streamToBucket = async (bucket: R2Bucket, key: string, upload: Upload & { readonly size: number }) => {
  const head = new Uint8Array(Math.min(upload.size, headBytes));
  let filled = 0;
  const capture = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (filled < head.length) {
        const take = Math.min(chunk.byteLength, head.length - filled);
        head.set(chunk.subarray(0, take), filled);
        filled += take;
      }
      controller.enqueue(chunk);
    },
  });
  const fixed = new FixedLengthStream(upload.size);
  await Promise.all([
    upload.body?.pipeThrough(capture).pipeTo(fixed.writable),
    bucket.put(key, fixed.readable, { httpMetadata: { contentType: upload.mime } }),
  ]);
  return head.subarray(0, filled);
};

const notFound = (id: string) => new NotFound({ message: `File ${id} not found` });

const titleOf = (fields: ReadonlyArray<FieldDefinition>, data: Record<string, unknown>, slug: string) => {
  for (const field of fields) {
    const value = data[field.name];
    if (field.type === "text" && typeof value === "string" && value.trim()) return value.trim();
  }
  return slug;
};

export class Media extends Context.Service<
  Media,
  {
    readonly list: (query: {
      readonly q?: string | undefined;
      readonly kind?: MediaKind | undefined;
      /** Only files uploaded in this project. */
      readonly projectId?: string | undefined;
      readonly limit: number;
      readonly cursor?: string | undefined;
    }) => Effect.Effect<
      {
        readonly data: ReadonlyArray<MediaItem>;
        readonly nextCursor: string | null;
        readonly total: number;
      },
      ValidationFailed
    >;
    readonly storage: Effect.Effect<{
      readonly usedBytes: number;
      readonly quotaBytes: number;
      readonly maxFileBytes: number;
    }>;
    readonly get: (id: string) => Effect.Effect<MediaItem, NotFound>;
    /** The stored object behind a file, for delivery. */
    readonly object: (
      id: string,
    ) => Effect.Effect<MediaItem & { readonly key: string; readonly path: string; readonly appPath: string }, NotFound>;
    readonly findMany: (ids: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<MediaItem>>;
    readonly usage: (id: string) => Effect.Effect<ReadonlyArray<MediaUsage>>;
    readonly upload: (
      input: Upload,
    ) => Effect.Effect<MediaItem, ValidationFailed | TooLarge | QuotaExceeded | PlanLimit | UnsupportedType>;
    readonly update: (id: string, input: UpdateMedia) => Effect.Effect<MediaItem, NotFound>;
    readonly remove: (id: string, options: { readonly force: boolean }) => Effect.Effect<void, NotFound | Conflict>;
  }
>()("kladde/Media") {
  static readonly layer = Layer.effect(
    Media,
    Effect.gen(function* () {
      const db = yield* Db;
      const billing = yield* Billing;
      const storage = yield* Storage;
      const workspace = yield* Workspace;
      const inWorkspace = eq(media.organizationId, workspace.id);

      /**
       * Where this workspace's files are public: on a custom-domain request the host itself; otherwise
       * the slug and the active custom domain, if any, in one read that runs only when a URL is built.
       */
      const site = workspace.host
        ? Effect.succeed<PublicSite>({ origin: storage.origin, slug: workspace.slug ?? "", host: workspace.host })
        : yield* Effect.cached(
            db
              .run((d) =>
                d
                  .select({ slug: organization.slug, host: customDomains.hostname })
                  .from(organization)
                  .leftJoin(
                    customDomains,
                    and(eq(customDomains.organizationId, organization.id), eq(customDomains.status, "active")),
                  )
                  .where(eq(organization.id, workspace.id))
                  .limit(1),
              )
              .pipe(
                Effect.orDie,
                Effect.map(
                  ([row]): PublicSite => ({ origin: storage.origin, slug: row?.slug ?? "", host: row?.host ?? null }),
                ),
              ),
          );

      const toItems = (rows: ReadonlyArray<MediaRow>) => site.pipe(Effect.map((current) => rows.map(toMedia(current))));

      const findRow = (id: string) =>
        db
          .run((d) =>
            d
              .select()
              .from(media)
              .where(and(inWorkspace, eq(media.id, id)))
              .limit(1),
          )
          .pipe(
            Effect.orDie,
            Effect.flatMap(([row]) => (row ? Effect.succeed(row) : Effect.fail(notFound(id)))),
          );

      const get = (id: string) =>
        findRow(id).pipe(
          Effect.flatMap((row) => toItems([row])),
          Effect.map(([item]) => item as MediaItem),
        );

      const object = (id: string) =>
        Effect.gen(function* () {
          const row = yield* findRow(id);
          const current = yield* site;
          /** The path this request's host serves the file at: no slug on a custom domain, the slug form elsewhere. */
          const path = mediaPath(workspace.host ? current : { slug: current.slug }, row.id, fileOf(row));
          return {
            ...toMedia(current)(row),
            key: row.key,
            path,
            appPath: mediaPath({ slug: current.slug }, row.id, fileOf(row)),
          };
        });

      const usedBytes = db
        .run((d) =>
          d
            .select({ used: sum(media.size) })
            .from(media)
            .where(inWorkspace),
        )
        .pipe(
          Effect.orDie,
          Effect.map(([row]) => Number(row?.used ?? 0)),
        );

      const list = Effect.fn("Media.list")(function* (query: {
        readonly q?: string | undefined;
        readonly kind?: MediaKind | undefined;
        readonly projectId?: string | undefined;
        readonly limit: number;
        readonly cursor?: string | undefined;
      }) {
        const cursor = query.cursor === undefined ? undefined : yield* decodeCursor(query.cursor);
        const search = query.q?.trim();
        const filter = and(
          inWorkspace,
          search ? dialect.containsInsensitive(media.filename, search) : undefined,
          query.kind ? inArray(media.mime, [...mediaTypes[query.kind]]) : undefined,
          query.projectId ? eq(media.projectId, query.projectId) : undefined,
        );
        const after: SQL | undefined = cursor
          ? or(
              lt(media.createdAt, new Date(cursor.at)),
              and(eq(media.createdAt, new Date(cursor.at)), lt(media.id, cursor.id)),
            )
          : undefined;
        const [rows, [totals]] = yield* Effect.all(
          [
            db.run((d) =>
              d
                .select()
                .from(media)
                .where(and(filter, after))
                .orderBy(desc(media.createdAt), desc(media.id))
                .limit(query.limit + 1),
            ),
            db.run((d) => d.select({ total: count() }).from(media).where(filter)),
          ],
          { concurrency: 2 },
        ).pipe(Effect.orDie);
        const page = toPage(rows, query.limit, (row) => ({ at: row.createdAt.getTime(), id: row.id }));
        return { data: yield* toItems(page.data), nextCursor: page.nextCursor, total: totals?.total ?? 0 };
      });

      const findMany = (ids: ReadonlyArray<string>) =>
        ids.length === 0
          ? Effect.succeed([])
          : db
              .run((d) =>
                d
                  .select()
                  .from(media)
                  .where(and(inWorkspace, inArray(media.id, [...new Set(ids)]))),
              )
              .pipe(Effect.orDie, Effect.flatMap(toItems));

      const usage = (id: string) =>
        db
          .run((d) =>
            d
              .select({
                id: entries.id,
                slug: entries.slug,
                status: entries.status,
                data: entries.data,
                collection: collections.slug,
                collectionName: collections.name,
                projectId: collections.projectId,
                fields: collections.fields,
              })
              .from(entries)
              .innerJoin(collections, eq(collections.id, entries.collectionId))
              .where(
                and(
                  eq(entries.organizationId, workspace.id),
                  dialect.someFieldEquals(collections.fields, entries.data, "media", id),
                ),
              ),
          )
          .pipe(
            Effect.orDie,
            Effect.map((rows) =>
              rows.map(
                (row): MediaUsage => ({
                  id: row.id,
                  slug: row.slug,
                  title: titleOf(row.fields, row.data, row.slug),
                  status: row.status,
                  collection: row.collection,
                  collectionName: row.collectionName,
                  projectId: row.projectId,
                  fields: row.fields
                    .filter((field) => field.type === "media" && row.data[field.name] === id)
                    .map((field) => field.name),
                }),
              ),
            ),
          );

      const upload = Effect.fn("Media.upload")(function* (input: Upload) {
        if (!kindOf(input.mime)) {
          return yield* new UnsupportedType({
            message: input.mime
              ? `Files of type ${input.mime} can't be uploaded. Use an image, PDF, MP4 video, audio, text, Markdown or JSON file.`
              : "The upload has no Content-Type",
          });
        }
        const size = input.size;
        if (size === undefined || !input.body) {
          return yield* new ValidationFailed({
            message: "Invalid body",
            issues: [{ path: "body", message: "Send the file as the request body with a Content-Length" }],
          });
        }
        if (size === 0) {
          return yield* new ValidationFailed({
            message: "Invalid body",
            issues: [{ path: "body", message: "The file is empty" }],
          });
        }
        if (size > storage.maxFileBytes) {
          return yield* new TooLarge({
            message: `Files can be at most ${formatBytes(storage.maxFileBytes)}. This one is ${formatBytes(size)}.`,
          });
        }
        const [used, { plan, billed, limits }] = yield* Effect.all([usedBytes, billing.entitlement(workspace.id)], {
          concurrency: 2,
        });
        if (used + size > limits.storageBytes) {
          const left = formatBytes(Math.max(0, limits.storageBytes - used));
          const total = formatBytes(limits.storageBytes);
          if (billed && plan === "free") {
            return yield* new PlanLimit({ limit: "storage", message: planLimitMessage.storage(left, total) });
          }
          return yield* new QuotaExceeded({
            message: `This workspace has ${left} of its ${total} storage left. Delete files to make room.`,
          });
        }

        const id = crypto.randomUUID();
        const filename = displayFilename(input.filename);
        const key = `w/${workspace.id}/${id}/${safeFilename(filename)}`;
        const discard = Effect.promise(() => storage.bucket.delete(key).catch(() => undefined));
        const head = yield* Effect.tryPromise({
          try: () => streamToBucket(storage.bucket, key, { ...input, size }),
          catch: () =>
            new ValidationFailed({
              message: "Invalid body",
              issues: [{ path: "body", message: "The upload was cut off or didn't match its Content-Length" }],
            }),
        }).pipe(Effect.tapError(() => discard));
        const { valid, width, height } = inspect(input.mime, head);
        if (!valid) {
          yield* discard;
          return yield* new ValidationFailed({
            message: "Invalid body",
            issues: [{ path: "body", message: `The file's contents aren't ${input.mime}` }],
          });
        }
        const [row] = yield* db
          .run((d) =>
            d
              .insert(media)
              .values({
                id,
                organizationId: workspace.id,
                projectId: workspace.project.id,
                key,
                filename,
                mime: input.mime,
                size,
                width: width ?? null,
                height: height ?? null,
                createdBy: input.userId,
              })
              .returning(),
          )
          .pipe(
            Effect.orDie,
            Effect.onError(() => discard),
          );
        if (!row) return yield* Effect.die(new Error("Insert returned no row"));
        const [item] = yield* toItems([row]);
        return item as MediaItem;
      });

      const update = Effect.fn("Media.update")(function* (id: string, input: UpdateMedia) {
        const [row] = yield* db
          .run((d) =>
            d
              .update(media)
              .set({ alt: input.alt?.trim() || null })
              .where(and(inWorkspace, eq(media.id, id)))
              .returning(),
          )
          .pipe(Effect.orDie);
        if (!row) return yield* notFound(id);
        const [item] = yield* toItems([row]);
        return item as MediaItem;
      });

      /**
       * Deletes the row first and the object after, so a failure can only leave an unreachable object.
       * A forced delete clears the file from every entry that used it in the same batch.
       */
      const remove = Effect.fn("Media.remove")(function* (id: string, options: { readonly force: boolean }) {
        const item = yield* object(id);
        const used = yield* usage(id);
        if (used.length > 0 && !options.force) {
          return yield* new Conflict({
            message: `"${item.filename}" is used by ${used.length === 1 ? "1 entry" : `${used.length} entries`}. Delete it with force to clear it from them.`,
          });
        }
        yield* db
          .atomic((d) => [
            d.delete(media).where(and(inWorkspace, eq(media.id, id))),
            ...used.map((entry) =>
              d
                .update(entries)
                .set({
                  data: dialect.withNullKeys(entries.data, entry.fields),
                })
                .where(and(eq(entries.organizationId, workspace.id), eq(entries.id, entry.id))),
            ),
          ])
          .pipe(Effect.orDie);
        yield* Effect.promise(() =>
          Promise.all([
            storage.bucket.delete(item.key),
            edgeCache().delete(new Request(storage.origin + item.appPath)),
            ...(item.url.startsWith(storage.origin) ? [] : [edgeCache().delete(new Request(item.url))]),
          ]).catch((error) => console.error("Media cleanup failed", item.key, error)),
        );
      });

      return Media.of({
        list,
        storage: Effect.all([usedBytes, billing.entitlement(workspace.id)], { concurrency: 2 }).pipe(
          Effect.map(([usedBytes, { limits }]) => ({
            usedBytes,
            quotaBytes: limits.storageBytes,
            maxFileBytes: storage.maxFileBytes,
          })),
        ),
        get,
        object,
        findMany,
        usage,
        upload,
        update,
        remove,
      });
    }),
  );
}
