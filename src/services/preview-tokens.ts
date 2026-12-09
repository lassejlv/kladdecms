import { and, desc, eq } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";
import { type Forbidden, NotFound, type PlanLimit } from "../api/errors";
import { previewTokens } from "../db/schema";
import { Billing, requireBranches } from "./billing";
import { type Database, Db } from "./db";
import { requireRole, Workspace } from "./workspace";

export const CreatePreviewToken = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
});
export type CreatePreviewToken = typeof CreatePreviewToken.Type;

const prefix = "kpt_";

const sha256 = async (value: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * Whether a bearer token is a live preview token of this workspace. It stamps last use, at most once
 * a minute so previews don't write on every request.
 */
export const verifyPreviewToken = async (db: Database, workspaceId: string, authorization: string | undefined) => {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  if (!token?.startsWith(prefix)) return false;
  const [row] = await db
    .select({ id: previewTokens.id, lastUsedAt: previewTokens.lastUsedAt })
    .from(previewTokens)
    .where(and(eq(previewTokens.tokenHash, await sha256(token)), eq(previewTokens.organizationId, workspaceId)))
    .limit(1);
  if (!row) return false;
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await db.update(previewTokens).set({ lastUsedAt: new Date() }).where(eq(previewTokens.id, row.id));
  }
  return true;
};

export class PreviewTokens extends Context.Service<
  PreviewTokens,
  {
    readonly list: Effect.Effect<
      ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly createdAt: string;
        readonly lastUsedAt: string | null;
      }>
    >;
    /** Creates a token and returns its value, the only time it is ever shown: only a hash is stored. */
    readonly create: (input: CreatePreviewToken) => Effect.Effect<
      {
        readonly id: string;
        readonly name: string;
        readonly token: string;
        readonly createdAt: string;
        readonly lastUsedAt: null;
      },
      PlanLimit | Forbidden
    >;
    readonly revoke: (id: string) => Effect.Effect<void, NotFound | Forbidden>;
  }
>()("kladde/PreviewTokens") {
  static readonly layer = Layer.effect(
    PreviewTokens,
    Effect.gen(function* () {
      const db = yield* Db;
      const billing = yield* Billing;
      const workspace = yield* Workspace;
      const inWorkspace = eq(previewTokens.organizationId, workspace.id);
      const settingsAccess = requireRole(
        workspace,
        "admin",
        "Only workspace admins and owners can manage preview tokens",
      );

      const list = db
        .run((d) => d.select().from(previewTokens).where(inWorkspace).orderBy(desc(previewTokens.createdAt)))
        .pipe(
          Effect.orDie,
          Effect.map((rows) =>
            rows.map((row) => ({
              id: row.id,
              name: row.name,
              createdAt: row.createdAt.toISOString(),
              lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
            })),
          ),
        );

      const create = Effect.fn("PreviewTokens.create")(function* (input: CreatePreviewToken) {
        yield* settingsAccess;
        yield* requireBranches(billing, workspace.id, "preview_tokens");
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        const token =
          prefix +
          btoa(String.fromCharCode(...bytes))
            .replaceAll("+", "-")
            .replaceAll("/", "_")
            .replace(/=+$/, "");
        const id = crypto.randomUUID();
        const createdAt = new Date();
        const tokenHash = yield* Effect.promise(() => sha256(token));
        yield* db
          .run((d) =>
            d.insert(previewTokens).values({
              id,
              organizationId: workspace.id,
              name: input.name,
              tokenHash,
              createdBy: workspace.userId,
              createdAt,
            }),
          )
          .pipe(Effect.orDie);
        return { id, name: input.name, token, createdAt: createdAt.toISOString(), lastUsedAt: null };
      });

      const revoke = Effect.fn("PreviewTokens.revoke")(function* (id: string) {
        yield* settingsAccess;
        const deleted = yield* db
          .run((d) =>
            d
              .delete(previewTokens)
              .where(and(inWorkspace, eq(previewTokens.id, id)))
              .returning({ id: previewTokens.id }),
          )
          .pipe(Effect.orDie);
        if (deleted.length === 0) return yield* new NotFound({ message: "Preview token not found" });
      });

      return PreviewTokens.of({ list, create, revoke });
    }),
  );
}
