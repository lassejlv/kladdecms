import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, type Forbidden, NotFound, ValidationFailed } from "../api/errors";
import { dialect } from "../db/dialect";
import {
  branchDocs,
  branches,
  changeRequestEvents,
  changeRequests,
  collections,
  commits,
  entries,
  projects,
  user,
} from "../db/schema";
import { entryDataSchema, type FieldDefinition } from "../domain/fields";
import { type CollectionSnapshot, changedFields, type EntrySnapshot, type Snapshot } from "../domain/history";
import { type DocPlan, planDoc, type Resolutions } from "../domain/merge";
import { type Database, Db } from "./db";
import { requireRole, Workspace } from "./workspace";

const Title = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));
const Body = Schema.String.check(Schema.isMaxLength(10_000));

export const OpenChangeRequest = Schema.Struct({
  branch: Schema.String,
  title: Title,
  description: Schema.optionalKey(Body),
});
export type OpenChangeRequest = typeof OpenChangeRequest.Type;

export const Comment = Schema.Struct({ body: Body.check(Schema.isMinLength(1)) });

const ResolutionSchema = Schema.Union([
  Schema.Struct({ pick: Schema.Literals(["ours", "theirs"]) }),
  Schema.Struct({ value: Schema.Unknown }),
]);
export const MergeInput = Schema.Struct({
  resolutions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Record(Schema.String, ResolutionSchema))),
});

type Row = typeof changeRequests.$inferSelect;

/** One document in a change request: its merge plan plus what the admin needs to show it. */
export type DocView = DocPlan & {
  /** What the plan was made from, so the admin can re-plan as conflicts get resolved. */
  readonly base: Snapshot | undefined;
  readonly mainMoved: boolean;
  readonly collection: {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly fields: ReadonlyArray<FieldDefinition>;
    /** The project it belongs to (after the merge, for one the branch created); absent on requests merged before projects. */
    readonly project?: { readonly id: string; readonly slug: string; readonly name: string } | null;
  } | null;
};

const notFound = (number: number) => new NotFound({ message: `Change request #${number} not found` });

/**
 * Aborts the merge (the atomic unit rolls back whole) unless main's head commit of a document is
 * still the one the merge was planned against.
 */
const guard = (d: Database, requestId: string, targetId: string, expected: string | null) =>
  d
    .select({
      ok: dialect.abortUnless(
        dialect.same(
          sql`(select ${commits.id} || ':' || ${dialect.epochMs(commits.updatedAt)} from ${commits} where ${commits.targetId} = ${targetId} and ${commits.branchId} is null order by ${commits.createdAt} desc, ${commits.id} desc limit 1)`,
          expected,
        ),
        "main moved",
      ),
    })
    .from(changeRequests)
    .where(eq(changeRequests.id, requestId));

export class ChangeRequests extends Context.Service<
  ChangeRequests,
  {
    readonly list: (status: "open" | "merged" | "closed") => Effect.Effect<ReadonlyArray<ReturnType<typeof summaryOf>>>;
    readonly open: (input: OpenChangeRequest) => Effect.Effect<ReturnType<typeof summaryOf>, NotFound | Conflict>;
    readonly get: (number: number, resolutions?: Resolutions) => Effect.Effect<Detail, NotFound>;
    readonly comment: (number: number, body: string) => Effect.Effect<void, NotFound>;
    readonly approve: (number: number) => Effect.Effect<void, NotFound | Conflict>;
    readonly setOpen: (number: number, open: boolean) => Effect.Effect<void, NotFound | Conflict>;
    readonly merge: (
      number: number,
      resolutions: Resolutions,
    ) => Effect.Effect<Detail, NotFound | Conflict | ValidationFailed | Forbidden>;
  }
>()("kladde/ChangeRequests") {
  static readonly layer = Layer.effect(
    ChangeRequests,
    Effect.gen(function* () {
      const db = yield* Db;
      const workspace = yield* Workspace;
      const orDie = <A, E>(effect: Effect.Effect<A, E>) => Effect.orDie(effect);

      const rowOf = Effect.fn("ChangeRequests.row")(function* (number: number) {
        const [row] = yield* orDie(
          db.run((d) =>
            d
              .select()
              .from(changeRequests)
              .where(and(eq(changeRequests.organizationId, workspace.id), eq(changeRequests.number, number)))
              .limit(1),
          ),
        );
        return row ? row : yield* notFound(number);
      });

      const names = (ids: ReadonlyArray<string | null>) => {
        const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
        return wanted.length === 0
          ? Effect.succeed(new Map<string, string>())
          : orDie(
              db.run((d) => d.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, wanted))),
            ).pipe(Effect.map((rows) => new Map(rows.map((row) => [row.id, row.name]))));
      };

      const eventsOf = (ids: ReadonlyArray<string>) =>
        ids.length === 0
          ? Effect.succeed([])
          : orDie(
              db.run((d) =>
                d
                  .select()
                  .from(changeRequestEvents)
                  .where(inArray(changeRequestEvents.changeRequestId, [...ids]))
                  .orderBy(changeRequestEvents.createdAt),
              ),
            );

      const list = Effect.fn("ChangeRequests.list")(function* (status: "open" | "merged" | "closed") {
        const rows = yield* orDie(
          db.run((d) =>
            d
              .select()
              .from(changeRequests)
              .where(and(eq(changeRequests.organizationId, workspace.id), eq(changeRequests.status, status)))
              .orderBy(desc(changeRequests.updatedAt)),
          ),
        );
        const events = yield* eventsOf(rows.map((row) => row.id));
        const people = yield* names([...rows.map((row) => row.authorId), ...events.map((item) => item.authorId)]);
        return rows.map((row) =>
          summaryOf(
            row,
            people,
            events.filter((event) => event.changeRequestId === row.id),
          ),
        );
      });

      /** Every document the branch changed, with its base, main's version now and the branch's version. */
      const branchDocsOf = Effect.fn("ChangeRequests.docs")(function* (branchId: string, resolutions: Resolutions) {
        const overlay = yield* orDie(
          db.run((d) =>
            d
              .select({
                kind: branchDocs.kind,
                targetId: branchDocs.targetId,
                collectionId: branchDocs.collectionId,
                headCommitId: branchDocs.headCommitId,
                baseCommitId: branchDocs.baseCommitId,
                deleted: branchDocs.deleted,
              })
              .from(branchDocs)
              .where(eq(branchDocs.branchId, branchId)),
          ),
        );
        if (overlay.length === 0)
          return { docs: [] as DocView[], heads: new Map<string, { id: string; stamp: string }>(), overlay };
        const targets = overlay.map((doc) => doc.targetId);
        const commitIds = overlay.flatMap((doc) => [doc.headCommitId, doc.baseCommitId ?? ""]).filter(Boolean);
        const [snapshots, mainEntries, mainCollections, mainHeads, workspaceProjects] = yield* Effect.all(
          [
            orDie(
              db.run((d) =>
                d
                  .select({ id: commits.id, snapshot: commits.snapshot })
                  .from(commits)
                  .where(inArray(commits.id, commitIds)),
              ),
            ),
            orDie(
              db.run((d) =>
                d
                  .select()
                  .from(entries)
                  .where(and(eq(entries.organizationId, workspace.id), inArray(entries.id, targets))),
              ),
            ),
            orDie(db.run((d) => d.select().from(collections).where(eq(collections.organizationId, workspace.id)))),
            orDie(
              db.run((d) =>
                d
                  .select({ id: commits.id, targetId: commits.targetId, updatedAt: commits.updatedAt })
                  .from(commits)
                  .where(
                    and(
                      eq(commits.organizationId, workspace.id),
                      isNull(commits.branchId),
                      inArray(commits.targetId, targets),
                    ),
                  )
                  .orderBy(desc(commits.createdAt), desc(commits.id)),
              ),
            ),
            orDie(
              db.run((d) =>
                d
                  .select({ id: projects.id, slug: projects.slug, name: projects.name, isDefault: projects.isDefault })
                  .from(projects)
                  .where(eq(projects.organizationId, workspace.id)),
              ),
            ),
          ],
          { concurrency: 5 },
        );
        const snapshot = (id: string | null) =>
          id ? (snapshots.find((row) => row.id === id)?.snapshot as unknown as Snapshot | undefined) : undefined;
        const heads = new Map<string, { id: string; stamp: string }>();
        for (const head of mainHeads) {
          if (!heads.has(head.targetId))
            heads.set(head.targetId, { id: head.id, stamp: `${head.id}:${head.updatedAt.getTime()}` });
        }
        // A collection's project; one that is gone (or a snapshot from before projects) lands in the default project.
        const projectOf = (id: string | undefined) => {
          const found =
            workspaceProjects.find((project) => project.id === id) ??
            workspaceProjects.find((project) => project.isDefault);
          return found ? { id: found.id, slug: found.slug, name: found.name } : null;
        };
        // Collections as the branch leaves them, for labels, grouping by project and validating merged entries.
        const branchCollections = new Map(
          mainCollections.map((row) => [
            row.id,
            { id: row.id, slug: row.slug, name: row.name, fields: row.fields, project: projectOf(row.projectId) },
          ]),
        );
        for (const doc of overlay) {
          const theirs = snapshot(doc.headCommitId) as CollectionSnapshot | undefined;
          if (doc.kind === "collection" && theirs && !doc.deleted) {
            branchCollections.set(doc.targetId, {
              id: doc.targetId,
              slug: theirs.slug,
              name: theirs.name,
              fields: theirs.fields,
              project: projectOf(mainCollections.find((row) => row.id === doc.targetId)?.projectId ?? theirs.project),
            });
          }
        }
        const docs = overlay.map((doc): DocView => {
          const main =
            doc.kind === "entry"
              ? mainEntries.find((row) => row.id === doc.targetId)
              : mainCollections.find((row) => row.id === doc.targetId);
          const ours: Snapshot | undefined = !main
            ? undefined
            : "data" in main
              ? {
                  slug: main.slug,
                  status: main.status,
                  publishedAt: main.publishedAt?.toISOString() ?? null,
                  data: main.data,
                }
              : { slug: main.slug, name: main.name, fields: main.fields, project: main.projectId };
          const input = {
            kind: doc.kind,
            targetId: doc.targetId,
            base: snapshot(doc.baseCommitId),
            ours,
            theirs: doc.deleted ? undefined : snapshot(doc.headCommitId),
            mainMoved: heads.get(doc.targetId)?.id !== (doc.baseCommitId ?? undefined),
          };
          return {
            ...planDoc(input, resolutions),
            base: input.base,
            mainMoved: input.mainMoved,
            collection: branchCollections.get(doc.kind === "entry" ? (doc.collectionId ?? "") : doc.targetId) ?? null,
          };
        });
        docs.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "collection" ? -1 : 1));
        return { docs, heads, overlay };
      });

      const detailOf = Effect.fn("ChangeRequests.detail")(function* (row: Row, resolutions: Resolutions) {
        const events = yield* eventsOf([row.id]);
        const people = yield* names([row.authorId, row.mergedBy, ...events.map((event) => event.authorId)]);
        const docs =
          row.status === "merged"
            ? (JSON.parse(events.findLast((event) => event.kind === "merge")?.body || "[]") as DocView[])
            : row.branchId
              ? (yield* branchDocsOf(row.branchId, resolutions)).docs
              : [];
        const visible = docs.filter((doc) => doc.change !== "none" || doc.docConflict || doc.unresolved > 0);
        return {
          ...summaryOf(row, people, events),
          description: row.description,
          mergedBy: row.mergedBy ? { id: row.mergedBy, name: people.get(row.mergedBy) ?? "" } : null,
          events: events.map((event) => ({
            id: event.id,
            kind: event.kind,
            body: event.kind === "merge" ? "" : event.body,
            author: event.authorId ? { id: event.authorId, name: people.get(event.authorId) ?? "" } : null,
            createdAt: event.createdAt.toISOString(),
          })),
          docs: visible,
          unresolved: visible.reduce((sum, doc) => sum + doc.unresolved, 0),
        };
      });

      const get = Effect.fn("ChangeRequests.get")(function* (number: number, resolutions: Resolutions = {}) {
        return yield* detailOf(yield* rowOf(number), resolutions);
      });

      const event =
        (row: Row, kind: "comment" | "approve" | "merge" | "close" | "reopen", body = "") =>
        (d: Database) =>
          d.insert(changeRequestEvents).values({
            id: crypto.randomUUID(),
            changeRequestId: row.id,
            authorId: workspace.userId ?? null,
            kind,
            body,
          });
      const touch =
        (row: Row, values: Partial<typeof changeRequests.$inferInsert> = {}) =>
        (d: Database) =>
          d
            .update(changeRequests)
            .set({ updatedAt: new Date(), ...values })
            .where(eq(changeRequests.id, row.id));

      const open = Effect.fn("ChangeRequests.open")(function* (input: OpenChangeRequest) {
        const [branch] = yield* orDie(
          db.run((d) =>
            d
              .select()
              .from(branches)
              .where(
                and(
                  eq(branches.organizationId, workspace.id),
                  eq(branches.name, input.branch),
                  isNull(branches.mergedAt),
                ),
              )
              .limit(1),
          ),
        );
        if (!branch) return yield* new NotFound({ message: `Branch "${input.branch}" not found` });
        const [existing] = yield* orDie(
          db.run((d) =>
            d
              .select({ number: changeRequests.number })
              .from(changeRequests)
              .where(and(eq(changeRequests.branchId, branch.id), eq(changeRequests.status, "open")))
              .limit(1),
          ),
        );
        if (existing) {
          return yield* new Conflict({
            message: `Branch "${branch.name}" already has an open change request (#${existing.number})`,
          });
        }
        const id = crypto.randomUUID();
        const insert = db.run((d) =>
          d
            .insert(changeRequests)
            .values({
              id,
              organizationId: workspace.id,
              number: sql`(select coalesce(max(${changeRequests.number}), 0) + 1 from ${changeRequests} where ${changeRequests.organizationId} = ${workspace.id})`,
              branchId: branch.id,
              branchName: branch.name,
              title: input.title.trim(),
              description: input.description?.trim() ?? "",
              authorId: workspace.userId ?? null,
            })
            .returning(),
        );
        // Two requests opened at once can pick the same number; the unique index catches it and one retry settles it.
        const [row] = yield* insert.pipe(
          Effect.catchTag("UniqueViolation", () => insert),
          orDie,
        );
        if (!row) return yield* Effect.die(new Error("Insert returned no row"));
        return summaryOf(row, yield* names([row.authorId]), []);
      });

      const requireOpen = (row: Row) =>
        row.status === "open"
          ? Effect.void
          : Effect.fail(new Conflict({ message: `Change request #${row.number} is ${row.status}` }));

      const comment = Effect.fn("ChangeRequests.comment")(function* (number: number, body: string) {
        const row = yield* rowOf(number);
        yield* orDie(db.atomic((d) => [event(row, "comment", body.trim())(d), touch(row)(d)]));
      });

      const approve = Effect.fn("ChangeRequests.approve")(function* (number: number) {
        const row = yield* rowOf(number);
        yield* requireOpen(row);
        const events = yield* eventsOf([row.id]);
        if (events.some((item) => item.kind === "approve" && item.authorId === workspace.userId)) return;
        yield* orDie(db.atomic((d) => [event(row, "approve")(d), touch(row)(d)]));
      });

      const setOpen = Effect.fn("ChangeRequests.setOpen")(function* (number: number, reopen: boolean) {
        const row = yield* rowOf(number);
        if (row.status === "merged") return yield* new Conflict({ message: `Change request #${number} is merged` });
        if ((row.status === "open") === reopen) return;
        if (reopen && !row.branchId) return yield* new Conflict({ message: `Branch "${row.branchName}" was deleted` });
        yield* orDie(
          db.atomic((d) => [
            event(row, reopen ? "reopen" : "close")(d),
            touch(row, { status: reopen ? "open" : "closed" })(d),
          ]),
        );
      });

      const merge = Effect.fn("ChangeRequests.merge")(function* (number: number, resolutions: Resolutions) {
        const row = yield* rowOf(number);
        yield* requireOpen(row);
        if (!row.branchId) return yield* new Conflict({ message: `Branch "${row.branchName}" was deleted` });
        const { docs, heads, overlay } = yield* branchDocsOf(row.branchId, resolutions);
        const unresolved = docs.reduce((sum, doc) => sum + doc.unresolved, 0);
        if (unresolved > 0) {
          return yield* new Conflict({
            message: `Resolve ${unresolved} conflict${unresolved === 1 ? "" : "s"} before merging`,
          });
        }
        // Entries are checked against their collection as it will be after the merge.
        const mergedFields = new Map(
          docs.flatMap((doc) =>
            doc.kind === "collection" && doc.result
              ? [[doc.targetId, (doc.result as CollectionSnapshot).fields] as const]
              : [],
          ),
        );
        const issues = docs.flatMap((doc) => {
          if (doc.kind !== "entry" || !doc.result || !doc.collection) return [];
          const fields = mergedFields.get(doc.collection.id) ?? doc.collection.fields;
          const result = Schema.decodeUnknownExit(entryDataSchema(fields))((doc.result as EntrySnapshot).data, {
            errors: "all",
            onExcessProperty: "error",
          });
          return result._tag === "Success"
            ? []
            : [{ path: `${doc.key}.data`, message: `Doesn't match the ${doc.collection.name} fields after the merge` }];
        });
        if (issues.length > 0) return yield* new ValidationFailed({ message: "Invalid data", issues });

        const now = new Date();
        const message = `#${row.number} ${row.title}`;
        const headOf = (doc: DocView) => overlay.find((item) => item.targetId === doc.targetId)?.headCommitId ?? null;
        const changing = docs.filter((doc) => doc.change !== "none");
        if (changing.some((doc) => doc.kind === "collection")) {
          yield* requireRole(
            workspace,
            "admin",
            "This change request changes collections, so an admin or owner has to merge it",
          );
        }
        const statements: Array<(d: Database) => BatchItem<"sqlite">> = [];
        for (const doc of docs)
          statements.push((d) => guard(d, row.id, doc.targetId, heads.get(doc.targetId)?.stamp ?? null));
        // Collections go first, so entries in a collection the branch created have it to point at.
        for (const doc of changing) {
          if (doc.kind !== "collection" || !doc.result) continue;
          const result = doc.result as CollectionSnapshot;
          statements.push((d) =>
            doc.ours
              ? d
                  .update(collections)
                  .set({ name: result.name, fields: result.fields, updatedAt: now })
                  .where(and(eq(collections.organizationId, workspace.id), eq(collections.id, doc.targetId)))
              : d.insert(collections).values({
                  id: doc.targetId,
                  organizationId: workspace.id,
                  projectId: doc.collection?.project?.id ?? "",
                  slug: result.slug,
                  name: result.name,
                  fields: result.fields,
                }),
          );
        }
        for (const doc of changing) {
          if (doc.kind !== "entry") continue;
          const result = doc.result as EntrySnapshot | undefined;
          const values = result && {
            slug: result.slug,
            data: result.data,
            status: result.status,
            publishedAt: result.publishedAt ? new Date(result.publishedAt) : null,
            updatedAt: now,
          };
          statements.push((d) =>
            !values
              ? d.delete(entries).where(and(eq(entries.organizationId, workspace.id), eq(entries.id, doc.targetId)))
              : doc.ours
                ? d
                    .update(entries)
                    .set(values)
                    .where(and(eq(entries.organizationId, workspace.id), eq(entries.id, doc.targetId)))
                : d.insert(entries).values({
                    id: doc.targetId,
                    organizationId: workspace.id,
                    collectionId: doc.collection?.id ?? "",
                    ...values,
                  }),
          );
        }
        for (const doc of changing) {
          const snapshot = doc.result ?? doc.ours;
          if (!snapshot) continue;
          statements.push((d) =>
            d.insert(commits).values({
              id: crypto.randomUUID().replaceAll("-", ""),
              organizationId: workspace.id,
              kind: doc.kind,
              targetId: doc.targetId,
              collectionId: doc.kind === "entry" ? (doc.collection?.id ?? null) : null,
              parentId: heads.get(doc.targetId)?.id ?? null,
              sourceId: headOf(doc),
              op: doc.result ? "merge" : "delete",
              message,
              fields: changedFields(doc.ours, snapshot),
              snapshot: { ...snapshot },
              authorId: workspace.userId ?? null,
              sealed: true,
              createdAt: now,
              updatedAt: now,
            }),
          );
        }
        const summary = changing.map(({ theirs: _, base: __, ...doc }) => ({ ...doc, fields: [] }));
        statements.push(event(row, "merge", JSON.stringify(summary)));
        statements.push(touch(row, { status: "merged", mergedAt: now, mergedBy: workspace.userId ?? null }));
        statements.push((d) =>
          d
            .update(branches)
            .set({ mergedAt: now })
            .where(eq(branches.id, row.branchId ?? "")),
        );
        const [first, ...rest] = statements;
        if (!first) return yield* Effect.die(new Error("Nothing to run"));
        yield* db
          .atomic((d) => [first(d), ...rest.map((statement) => statement(d))])
          .pipe(
            Effect.catchTag("UniqueViolation", () =>
              Effect.fail(new Conflict({ message: "A slug in this change request is already taken on main" })),
            ),
            Effect.catchDefect((defect) =>
              dialect.isAbort(defect)
                ? Effect.fail(
                    new Conflict({ message: "Main changed while merging. Review the changes and merge again." }),
                  )
                : Effect.die(defect),
            ),
          );
        return yield* get(number);
      });

      return ChangeRequests.of({ list, open, get, comment, approve, setOpen, merge });
    }),
  );
}

const summaryOf = (
  row: Row,
  people: ReadonlyMap<string, string>,
  events: ReadonlyArray<typeof changeRequestEvents.$inferSelect>,
) => ({
  number: row.number,
  title: row.title,
  status: row.status,
  branch: row.branchName,
  branchExists: row.branchId !== null,
  author: row.authorId ? { id: row.authorId, name: people.get(row.authorId) ?? "" } : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
  mergedAt: row.mergedAt?.toISOString() ?? null,
  comments: events.filter((event) => event.kind === "comment").length,
  approvals: [...new Set(events.filter((event) => event.kind === "approve").map((event) => event.authorId ?? ""))]
    .filter(Boolean)
    .map((id) => ({ id, name: people.get(id) ?? "" })),
});

type Detail = ReturnType<typeof summaryOf> & {
  readonly description: string;
  readonly mergedBy: { readonly id: string; readonly name: string } | null;
  readonly events: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly body: string;
    readonly author: { readonly id: string; readonly name: string } | null;
    readonly createdAt: string;
  }>;
  readonly docs: ReadonlyArray<DocView>;
  readonly unresolved: number;
};
