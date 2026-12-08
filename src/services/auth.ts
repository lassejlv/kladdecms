import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { organization } from "better-auth/plugins";
import { asc, count, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { Forbidden, Unauthorized } from "../api/errors";
import * as schema from "../db/schema";
import { isLocale, requestSignals, resolveLocale } from "../i18n/locales";
import { createTranslator, loadMessages } from "../i18n/translate";
import { createDb, Db } from "./db";
import { capturedMail, type Mail, Mailer, resetPasswordMail, verifyEmailMail } from "./mailer";
import { ensurePersonalWorkspace, isMember } from "./workspaces";

/** Cloud mode (IS_CLOUD_INSTANCE=true): open sign-up with required email verification. Otherwise self-hosted. */
export const isCloudInstance = (env: Env) => env.IS_CLOUD_INSTANCE?.trim().toLowerCase() === "true";

const isAdminEmail = (env: Env, email: string) => email.trim().toLowerCase() === env.ADMIN_EMAIL.trim().toLowerCase();

const mailerLayer = (env: Env) =>
  env.MAIL_TRANSPORT === "capture" ? Mailer.capture(capturedMail) : Mailer.cloudflare(env.EMAIL, env.MAIL_FROM);

const sendMail = (env: Env, mail: Mail) =>
  Effect.runPromise(
    Mailer.use((mailer) => mailer.send(mail)).pipe(
      Effect.tapError((error) => Effect.logError("Sending mail failed", error.code, error.message)),
      Effect.provide(mailerLayer(env)),
    ),
  );

/** Mail goes out in the recipient's saved language, else the one the request that sent it was in. */
const translatorFor = async (
  user: { readonly email: string; readonly language?: unknown },
  request: Request | undefined,
) => {
  const locale = resolveLocale({
    ...(request ? requestSignals(request) : {}),
    preference: isLocale(user.language) ? user.language : null,
  });
  return createTranslator(locale, await loadMessages(locale));
};

const build = (env: Env) => {
  const db = createDb(env.DB);
  const cloud = isCloudInstance(env);
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: env.TRUSTED_ORIGINS.split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    secret: env.BETTER_AUTH_SECRET,
    basePath: "/api/auth",
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    user: {
      additionalFields: {
        isInstanceAdmin: { type: "boolean", defaultValue: false, input: false },
        language: { type: "string", required: false, input: true },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: cloud,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }, request) =>
        sendMail(env, resetPasswordMail(user.email, url, await translatorFor(user, request))),
    },
    emailVerification: {
      sendOnSignUp: cloud,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }, request) =>
        sendMail(env, verifyEmailMail(user.email, url, await translatorFor(user, request))),
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
        "/request-password-reset": { window: 60, max: 3 },
        "/send-verification-email": { window: 60, max: 3 },
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!cloud) {
              if (!isAdminEmail(env, user.email)) {
                throw new APIError("FORBIDDEN", { message: "Sign-up is restricted to the configured admin email" });
              }
              const [row] = await db.select({ users: count() }).from(schema.user);
              if ((row?.users ?? 0) > 0) throw new APIError("FORBIDDEN", { message: "Sign-up is closed" });
            }
            // Self-hosted sign-up is limited to the operator-configured ADMIN_EMAIL, so that address is
            // trusted as verified. Otherwise switching the instance to cloud mode would lock the admin out.
            return {
              data: {
                ...user,
                emailVerified: cloud ? user.emailVerified : true,
                isInstanceAdmin: isAdminEmail(env, user.email),
              },
            };
          },
          after: async (user) => {
            await ensurePersonalWorkspace(db, user);
          },
        },
        update: {
          before: async (user) => {
            if (user.language !== undefined && user.language !== null && !isLocale(user.language)) {
              throw new APIError("BAD_REQUEST", { message: "Unsupported language" });
            }
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const [user] = await db.select().from(schema.user).where(eq(schema.user.id, session.userId)).limit(1);
            if (!user) return;
            const activeOrganizationId = await ensurePersonalWorkspace(db, user);
            return { data: { ...session, activeOrganizationId } };
          },
        },
      },
    },
    plugins: [organization({ allowUserToCreateOrganization: false })],
  });
};

export type AuthInstance = ReturnType<typeof build>;

const instances = new WeakMap<Env, AuthInstance>();

/**
 * Better Auth for users (email + password) with one personal workspace each (organization plugin).
 * Self-hosted: only ADMIN_EMAIL can sign up, once. Cloud: anyone can, after verifying their email.
 * One instance per isolate and env.
 */
export const createAuth = (env: Env): AuthInstance => {
  let auth = instances.get(env);
  if (!auth) {
    auth = build(env);
    instances.set(env, auth);
  }
  return auth;
};

export interface SessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly isInstanceAdmin: boolean;
  readonly activeWorkspaceId: string | null;
}

export interface Membership {
  readonly user: SessionUser;
  readonly workspaceId: string;
}

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role: string;
}

export class Auth extends Context.Service<
  Auth,
  {
    /** Whether this is a cloud instance and whether sign-up is open right now. */
    readonly instance: Effect.Effect<{ readonly cloud: boolean; readonly signupOpen: boolean }>;
    /** The signed-in user, or Unauthorized. In cloud mode an unverified email is Forbidden. */
    readonly requireUser: Effect.Effect<SessionUser, Unauthorized | Forbidden>;
    /** The signed-in user and the workspace they act in, checked against their memberships. */
    readonly requireMember: Effect.Effect<Membership, Unauthorized | Forbidden>;
    /** Workspaces the user belongs to, oldest first. */
    readonly workspaces: (userId: string) => Effect.Effect<ReadonlyArray<WorkspaceSummary>>;
  }
>()("kladde/Auth") {
  static readonly layer = (env: Env, headers: Headers) =>
    Layer.effect(
      Auth,
      Effect.gen(function* () {
        const db = yield* Db;
        const cloud = isCloudInstance(env);

        const workspaces = (userId: string) =>
          db
            .run((d) =>
              d
                .select({
                  id: schema.organization.id,
                  name: schema.organization.name,
                  slug: schema.organization.slug,
                  role: schema.member.role,
                })
                .from(schema.member)
                .innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
                .where(eq(schema.member.userId, userId))
                .orderBy(asc(schema.member.createdAt)),
            )
            .pipe(Effect.orDie);

        const requireUser: Effect.Effect<SessionUser, Unauthorized | Forbidden> = yield* Effect.cached(
          Effect.gen(function* () {
            const session = yield* Effect.promise(() => createAuth(env).api.getSession({ headers }));
            if (!session) return yield* new Unauthorized({ message: "Sign in to use the admin API" });
            if (cloud && !session.user.emailVerified) {
              return yield* new Forbidden({ message: "Verify your email address first" });
            }
            return {
              id: session.user.id,
              email: session.user.email,
              name: session.user.name,
              isInstanceAdmin: session.user.isInstanceAdmin === true,
              activeWorkspaceId: session.session.activeOrganizationId ?? null,
            };
          }),
        );

        const requireMember: Effect.Effect<Membership, Unauthorized | Forbidden> = Effect.gen(function* () {
          const user = yield* requireUser;
          const active = user.activeWorkspaceId;
          if (active && (yield* db.run((d) => isMember(d, user.id, active)).pipe(Effect.orDie))) {
            return { user, workspaceId: active };
          }
          const [first] = yield* workspaces(user.id);
          if (!first) return yield* new Forbidden({ message: "You do not belong to a workspace" });
          return { user, workspaceId: first.id };
        });

        const instance = cloud
          ? Effect.succeed({ cloud: true, signupOpen: true })
          : db
              .run((d) => d.select({ users: count() }).from(schema.user))
              .pipe(
                Effect.orDie,
                Effect.map(([row]) => ({ cloud: false, signupOpen: (row?.users ?? 0) === 0 })),
              );

        return Auth.of({ instance, requireUser, requireMember, workspaces });
      }),
    );
}
