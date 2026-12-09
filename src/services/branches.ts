import { and, count, desc, eq, isNull } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, NotFound, type PlanLimit } from "../api/errors";
import { branchDocs, branches, user } from "../db/schema";
import { Billing, requireBranches } from "./billing";
import { type Database, Db } from "./db";
import { Workspace } from "./workspace";

export const BranchName = Schema.String.check(
  Schema.isPattern(/^(?!main$)[a-z0-9][a-z0-9._/-]{0,62}$/, {
    message: "Expected a branch name of lowercase letters, digits, dots, dashes and slashes, other than main",
  }),
);

export const CreateBranch = Schema.Struct({ name: BranchName });
export type CreateBranch = typeof CreateBranch.Type;

export interface BranchRef {
  readonly id: string;
  readonly name: string;
}

/** Finds an unmerged branch of a workspace by name or id; a request's `ref` resolves through it. */
export const findBranch = (
  db: Database,
  workspaceId: string,
  by: { readonly name: string } | { readonly id: string },
) =>
  db
    .select({ id: branches.id, name: branches.name })
    .from(branches)
    .where(
      and(
        eq(branches.organizationId, workspaceId),
        "name" in by ? eq(branches.name, by.name) : eq(branches.id, by.id),
        isNull(branches.mergedAt),
      ),
    )
    .limit(1)
    .then(([row]): BranchRef | undefined => row);

export class Branches extends Context.Service<
  Branches,
  {
    /** Unmerged branches, newest first, with how many documents each changed. */
    readonly list: Effect.Effect<
      ReadonlyArray<
        BranchRef & {
          readonly createdAt: string;
          readonly createdBy: { readonly id: string; readonly name: string } | null;
          readonly changes: number;
        }
      >
    >;
    /** Creating a branch is one insert: it starts empty and reads through to main. */
    readonly create: (input: CreateBranch) => Effect.Effect<BranchRef, Conflict | PlanLimit>;
    readonly remove: (name: string) => Effect.Effect<void, NotFound>;
    /** The branch this request works on; null is main. */
    readonly current: BranchRef | null;
    readonly byName: (name: string) => Effect.Effect<BranchRef, NotFound>;
  }
>()("kladde/Branches") {
  static readonly layer = Layer.effect(
    Branches,
    Effect.gen(function* () {
      const db = yield* Db;
      const billing = yield* Billing;
      const workspace = yield* Workspace;
      const inWorkspace = eq(branches.organizationId, workspace.id);

      const list = db
        .run((d) =>
          d
            .select({
              id: branches.id,
              name: branches.name,
              createdAt: branches.createdAt,
              authorId: user.id,
              authorName: user.name,
              changes: count(branchDocs.targetId),
            })
            .from(branches)
            .leftJoin(user, eq(user.id, branches.createdBy))
            .leftJoin(branchDocs, eq(branchDocs.branchId, branches.id))
            .where(and(inWorkspace, isNull(branches.mergedAt)))
            .groupBy(branches.id, user.id)
            .orderBy(desc(branches.createdAt)),
        )
        .pipe(
          Effect.orDie,
          Effect.map((rows) =>
            rows.map((row) => ({
              id: row.id,
              name: row.name,
              createdAt: row.createdAt.toISOString(),
              createdBy: row.authorId ? { id: row.authorId, name: row.authorName ?? "" } : null,
              changes: row.changes,
            })),
          ),
        );

      const create = Effect.fn("Branches.create")(function* (input: CreateBranch) {
        yield* requireBranches(billing, workspace.id, "branches");
        const id = crypto.randomUUID();
        yield* db
          .run((d) =>
            d
              .insert(branches)
              .values({ id, organizationId: workspace.id, name: input.name, createdBy: workspace.userId }),
          )
          .pipe(
            Effect.catchTag("UniqueViolation", () =>
              Effect.fail(new Conflict({ message: `A branch named "${input.name}" already exists` })),
            ),
          );
        return { id, name: input.name };
      });

      const remove = Effect.fn("Branches.remove")(function* (name: string) {
        const deleted = yield* db
          .run((d) =>
            d
              .delete(branches)
              .where(and(inWorkspace, eq(branches.name, name)))
              .returning({ id: branches.id }),
          )
          .pipe(Effect.orDie);
        if (deleted.length === 0) return yield* new NotFound({ message: `Branch "${name}" not found` });
      });

      const byName = (name: string) =>
        db
          .run((d) => findBranch(d, workspace.id, { name }))
          .pipe(
            Effect.orDie,
            Effect.flatMap((branch) =>
              branch ? Effect.succeed(branch) : Effect.fail(new NotFound({ message: `Branch "${name}" not found` })),
            ),
          );

      return Branches.of({ list, create, remove, current: workspace.branch ?? null, byName });
    }),
  );
}
