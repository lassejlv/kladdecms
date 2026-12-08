import { and, desc, eq, isNull, lt, or, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { Context, Effect, Layer, Schema } from "effect";
import { NotFound, type ValidationFailed } from "../api/errors";
import { type CommitKind, type CommitOp, commits, user } from "../db/schema";
import { type Cursor, decodeCursor, toPage } from "../domain/cursor";
import { changedFields, coalesceWindowMs, type EntrySnapshot, type Snapshot } from "../domain/history";
import { type Database, Db } from "./db";
import type { Page, PageQuery } from "./entries";
import { Workspace } from "./workspace";

/** An optional commit message; blank means none, and the admin describes the commit from what changed. */
export const Message = Schema.String.check(Schema.isMaxLength(500));

/** One write to record: the document's state before (none when it is new) and after. */
export interface Change {
  readonly kind: CommitKind;
  readonly targetId: string;
  readonly collectionId?: string | undefined;
  readonly op: CommitOp;
  readonly message?: string | undefined;
  readonly sourceId?: string | undefined;
  readonly before: Snapshot | undefined;
  readonly after: Snapshot;
}

/** A statement to run in the same batch as the write it records. */
export type Recording = (d: Database) => BatchItem<"sqlite">;

const summaryColumns = {
  id: commits.id,
  kind: commits.kind,
  targetId: commits.targetId,
  parentId: commits.parentId,
  sourceId: commits.sourceId,
  op: commits.op,
  message: commits.message,
  fields: commits.fields,
  authorId: commits.authorId,
  authorName: user.name,
  createdAt: commits.createdAt,
  updatedAt: commits.updatedAt,
};
type SummaryRow = { [K in keyof typeof summaryColumns]: (typeof summaryColumns)[K]["_"]["data"] | null } & {
  readonly id: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

const toSummary = (row: SummaryRow) => ({
  id: row.id,
  kind: row.kind as CommitKind,
  targetId: row.targetId as string,
  parentId: row.parentId,
  sourceId: row.sourceId,
  op: row.op as CommitOp,
  message: row.message,
  fields: row.fields ?? [],
  author: row.authorId ? { id: row.authorId, name: row.authorName ?? "" } : null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
export type CommitSummary = ReturnType<typeof toSummary>;
export type Commit = CommitSummary & { readonly snapshot: Snapshot };

const newId = () => crypto.randomUUID().replaceAll("-", "");

const isDraft = (snapshot: Snapshot) => (snapshot as EntrySnapshot).status === "draft";

export class History extends Context.Service<
  History,
  {
    /**
     * The statements that record a write: none when nothing changed, else one that inserts a commit
     * or amends the author's working commit (a draft autosaved within the last two minutes).
     */
    readonly record: (change: Change) => Effect.Effect<ReadonlyArray<Recording>>;
    readonly list: (
      kind: CommitKind,
      targetId: string,
      query: PageQuery,
    ) => Effect.Effect<Page<CommitSummary>, ValidationFailed>;
    readonly get: (id: string) => Effect.Effect<Commit, NotFound>;
  }
>()("kladde/History") {
  static readonly layer = Layer.effect(
    History,
    Effect.gen(function* () {
      const db = yield* Db;
      const workspace = yield* Workspace;
      const inWorkspace = eq(commits.organizationId, workspace.id);
      const onMain = isNull(commits.branchId);

      const record = Effect.fn("History.record")(function* (change: Change) {
        const fields = changedFields(change.before, change.after);
        if (change.op === "update" && fields.length === 0 && !change.message) return [];
        const [latest] = yield* db
          .run((d) =>
            d
              .select()
              .from(commits)
              .where(and(inWorkspace, onMain, eq(commits.targetId, change.targetId)))
              .orderBy(desc(commits.createdAt), desc(commits.id))
              .limit(1),
          )
          .pipe(Effect.orDie);
        const now = new Date();
        const amend =
          latest !== undefined &&
          change.op === "update" &&
          !change.message &&
          change.kind === "entry" &&
          isDraft(change.after) &&
          workspace.userId !== undefined &&
          latest.authorId === workspace.userId &&
          (latest.op === "create" || latest.op === "update") &&
          !latest.message &&
          !latest.sealed &&
          now.getTime() - latest.createdAt.getTime() < coalesceWindowMs;
        if (amend) {
          const merged = [...new Set([...latest.fields, ...fields])];
          return [
            (d: Database) =>
              d
                .update(commits)
                .set({ snapshot: { ...change.after }, fields: merged, updatedAt: now })
                .where(eq(commits.id, latest.id)),
          ];
        }
        return [
          (d: Database) =>
            d.insert(commits).values({
              id: newId(),
              organizationId: workspace.id,
              kind: change.kind,
              targetId: change.targetId,
              collectionId: change.collectionId ?? null,
              parentId: latest?.id ?? null,
              sourceId: change.sourceId ?? null,
              op: change.op,
              message: change.message || null,
              fields,
              snapshot: { ...change.after },
              authorId: workspace.userId ?? null,
              createdAt: now,
              updatedAt: now,
            }),
        ];
      });

      const after = (cursor: Cursor | undefined): SQL | undefined =>
        cursor
          ? or(
              lt(commits.createdAt, new Date(cursor.at)),
              and(eq(commits.createdAt, new Date(cursor.at)), lt(commits.id, cursor.id)),
            )
          : undefined;

      const list = Effect.fn("History.list")(function* (kind: CommitKind, targetId: string, query: PageQuery) {
        const cursor = query.cursor === undefined ? undefined : yield* decodeCursor(query.cursor);
        const rows = yield* db
          .run((d) =>
            d
              .select(summaryColumns)
              .from(commits)
              .leftJoin(user, eq(user.id, commits.authorId))
              .where(and(inWorkspace, onMain, eq(commits.targetId, targetId), eq(commits.kind, kind), after(cursor)))
              .orderBy(desc(commits.createdAt), desc(commits.id))
              .limit(query.limit + 1),
          )
          .pipe(Effect.orDie);
        const page = toPage(rows, query.limit, (row) => ({ at: row.createdAt.getTime(), id: row.id }));
        return { data: page.data.map(toSummary), nextCursor: page.nextCursor };
      });

      const get = Effect.fn("History.get")(function* (id: string) {
        const [row] = yield* db
          .run((d) =>
            d
              .select({ ...summaryColumns, snapshot: commits.snapshot })
              .from(commits)
              .leftJoin(user, eq(user.id, commits.authorId))
              .where(and(inWorkspace, eq(commits.id, id)))
              .limit(1),
          )
          .pipe(Effect.orDie);
        if (!row) return yield* new NotFound({ message: `Commit ${id} not found` });
        return { ...toSummary(row), snapshot: row.snapshot as unknown as Snapshot };
      });

      return History.of({ record, list, get });
    }),
  );
}
