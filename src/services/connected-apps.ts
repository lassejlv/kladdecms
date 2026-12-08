import { and, desc, eq, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { NotFound } from "../api/errors";
import { oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken } from "../db/schema";
import { Db } from "./db";
import { Workspace } from "./workspace";

export interface ConnectedApp {
  readonly clientId: string;
  readonly name: string;
  readonly uri: string | null;
  readonly scopes: ReadonlyArray<string>;
  readonly connectedAt: string;
  readonly lastUsedAt: string | null;
}

/** Better Auth stores scopes as a JSON array in a text column; older rows may hold a space-separated string. */
const toList = (value: unknown): ReadonlyArray<string> => {
  if (typeof value === "string") {
    try {
      return toList(JSON.parse(value));
    } catch {
      return value.split(" ").filter(Boolean);
    }
  }
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
};

/**
 * OAuth clients (MCP assistants) a user has authorised for the current workspace. Consent is stored
 * per user, client and workspace (the consent reference), so listing and revoking never reach
 * another workspace's grants.
 */
export class ConnectedApps extends Context.Service<
  ConnectedApps,
  {
    readonly list: (userId: string) => Effect.Effect<ReadonlyArray<ConnectedApp>>;
    /** Deletes the consent and revokes the client's tokens for this user and workspace. */
    readonly revoke: (userId: string, clientId: string) => Effect.Effect<void, NotFound>;
  }
>()("kladde/ConnectedApps") {
  static readonly layer = Layer.effect(
    ConnectedApps,
    Effect.gen(function* () {
      const db = yield* Db;
      const workspace = yield* Workspace;

      const grant = (userId: string) =>
        and(eq(oauthConsent.userId, userId), eq(oauthConsent.referenceId, workspace.id));

      const lastUsed = sql<number | null>`(
        select max(${oauthRefreshToken.createdAt}) from ${oauthRefreshToken}
        where ${oauthRefreshToken.clientId} = ${oauthConsent.clientId}
          and ${oauthRefreshToken.userId} = ${oauthConsent.userId}
          and ${oauthRefreshToken.referenceId} = ${oauthConsent.referenceId}
      )`;

      const list = Effect.fn("ConnectedApps.list")(function* (userId: string) {
        const rows = yield* db
          .run((d) =>
            d
              .select({
                clientId: oauthConsent.clientId,
                name: oauthClient.name,
                uri: oauthClient.uri,
                scopes: oauthConsent.scopes,
                connectedAt: oauthConsent.createdAt,
                lastUsedAt: lastUsed,
              })
              .from(oauthConsent)
              .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
              .where(grant(userId))
              .orderBy(desc(oauthConsent.createdAt)),
          )
          .pipe(Effect.orDie);
        return rows.map(
          (row): ConnectedApp => ({
            clientId: row.clientId,
            name: row.name ?? row.clientId,
            uri: row.uri?.startsWith("https://") ? row.uri : null,
            scopes: toList(row.scopes),
            connectedAt: row.connectedAt.toISOString(),
            lastUsedAt: row.lastUsedAt === null ? null : new Date(row.lastUsedAt).toISOString(),
          }),
        );
      });

      const revoke = Effect.fn("ConnectedApps.revoke")(function* (userId: string, clientId: string) {
        const [deleted] = yield* db
          .run((d) =>
            d.batch([
              d
                .delete(oauthConsent)
                .where(and(grant(userId), eq(oauthConsent.clientId, clientId)))
                .returning({ id: oauthConsent.id }),
              d
                .update(oauthRefreshToken)
                .set({ revoked: new Date() })
                .where(
                  and(
                    eq(oauthRefreshToken.clientId, clientId),
                    eq(oauthRefreshToken.userId, userId),
                    eq(oauthRefreshToken.referenceId, workspace.id),
                  ),
                ),
              d
                .delete(oauthAccessToken)
                .where(
                  and(
                    eq(oauthAccessToken.clientId, clientId),
                    eq(oauthAccessToken.userId, userId),
                    eq(oauthAccessToken.referenceId, workspace.id),
                  ),
                ),
            ]),
          )
          .pipe(Effect.orDie);
        if (deleted.length === 0) return yield* new NotFound({ message: "No connected app with that id" });
      });

      return ConnectedApps.of({ list, revoke });
    }),
  );
}
