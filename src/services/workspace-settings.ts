import { and, eq, isNull } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { Conflict, Forbidden } from "../api/errors";
import { branches, changeRequests, member, organization } from "../db/schema";
import { Db } from "./db";
import { Workspace } from "./workspace";

export const UpdateWorkspaceSettings = Schema.Struct({ versionControl: Schema.Boolean });

/** The active workspace's own settings; owners change them. */
export class WorkspaceSettings extends Context.Service<
  WorkspaceSettings,
  {
    readonly get: Effect.Effect<Settings>;
    /**
     * Turns version control on or off. Off is refused while open branches or open change requests
     * exist, so nothing in flight disappears; commits keep being written either way.
     */
    readonly setVersionControl: (on: boolean) => Effect.Effect<Settings, Forbidden | Conflict>;
  }
>()("kladde/WorkspaceSettings") {
  static readonly layer = Layer.effect(
    WorkspaceSettings,
    Effect.gen(function* () {
      const db = yield* Db;
      const workspace = yield* Workspace;

      const get = Effect.gen(function* () {
        const [[org], [role], open, requests] = yield* Effect.all(
          [
            db.run((d) =>
              d
                .select({ versionControl: organization.versionControl })
                .from(organization)
                .where(eq(organization.id, workspace.id)),
            ),
            db.run((d) =>
              d
                .select({ role: member.role })
                .from(member)
                .where(and(eq(member.organizationId, workspace.id), eq(member.userId, workspace.userId ?? ""))),
            ),
            db.run((d) =>
              d
                .select({ id: branches.id, name: branches.name })
                .from(branches)
                .where(and(eq(branches.organizationId, workspace.id), isNull(branches.mergedAt))),
            ),
            db.run((d) =>
              d
                .select({
                  number: changeRequests.number,
                  title: changeRequests.title,
                  branchId: changeRequests.branchId,
                })
                .from(changeRequests)
                .where(and(eq(changeRequests.organizationId, workspace.id), eq(changeRequests.status, "open"))),
            ),
          ],
          { concurrency: 4 },
        ).pipe(Effect.orDie);
        return {
          versionControl: org?.versionControl === true,
          canManage: role?.role === "owner",
          openBranches: open.map((branch) => ({
            name: branch.name,
            request: requests.find((request) => request.branchId === branch.id)?.number ?? null,
          })),
          openRequests: requests.map((request) => ({ number: request.number, title: request.title })),
        };
      });

      const setVersionControl = Effect.fn("WorkspaceSettings.setVersionControl")(function* (on: boolean) {
        const current = yield* get;
        if (!current.canManage) {
          return yield* new Forbidden({ message: "Only workspace owners can change version control" });
        }
        if (!on && (current.openBranches.length > 0 || current.openRequests.length > 0)) {
          return yield* new Conflict({
            message: "Merge, close or delete the open branches and change requests before turning version control off",
          });
        }
        yield* db
          .run((d) => d.update(organization).set({ versionControl: on }).where(eq(organization.id, workspace.id)))
          .pipe(Effect.orDie);
        return { ...current, versionControl: on };
      });

      return WorkspaceSettings.of({ get, setVersionControl });
    }),
  );
}

type Settings = {
  readonly versionControl: boolean;
  readonly canManage: boolean;
  readonly openBranches: ReadonlyArray<{ readonly name: string; readonly request: number | null }>;
  readonly openRequests: ReadonlyArray<{ readonly number: number; readonly title: string }>;
};
