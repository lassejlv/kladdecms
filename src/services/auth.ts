import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { count } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { Unauthorized } from "../api/errors";
import * as schema from "../db/schema";
import { createDb } from "./db";

/**
 * Better Auth for admin users (email + password). Sign-up only accepts ADMIN_EMAIL and only
 * until the first user exists; that user is the admin. Further admins need an invite flow (not built yet).
 */
export const createAuth = (env: Env) => {
  const db = createDb(env.DB);
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: env.TRUSTED_ORIGINS.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    secret: env.BETTER_AUTH_SECRET,
    basePath: "/api/auth",
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    emailAndPassword: { enabled: true },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (user.email.toLowerCase() !== env.ADMIN_EMAIL.trim().toLowerCase()) {
              throw new APIError("FORBIDDEN", { message: "Sign-up is restricted to the configured admin email" });
            }
            const [row] = await db.select({ users: count() }).from(schema.user);
            if ((row?.users ?? 0) > 0) {
              throw new APIError("FORBIDDEN", { message: "Sign-up is closed" });
            }
          },
        },
      },
    },
  });
};

export interface AdminUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

export class Auth extends Context.Service<
  Auth,
  {
    /** The signed-in admin, or Unauthorized when the request has no valid session. */
    readonly requireUser: Effect.Effect<AdminUser, Unauthorized>;
  }
>()("kladde/Auth") {
  static readonly layer = (env: Env, headers: Headers) =>
    Layer.sync(Auth, () =>
      Auth.of({
        requireUser: Effect.promise(() => createAuth(env).api.getSession({ headers })).pipe(
          Effect.flatMap((session) =>
            session
              ? Effect.succeed({ id: session.user.id, email: session.user.email, name: session.user.name })
              : Effect.fail(new Unauthorized({ message: "Sign in to use the admin API" })),
          ),
        ),
      }),
    );
}
