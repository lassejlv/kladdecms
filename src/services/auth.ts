import { AsyncLocalStorage } from "node:async_hooks";
import { cimd } from "@better-auth/cimd";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { mcp } from "@better-auth/mcp";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { jwt, organization } from "better-auth/plugins";
import { count, eq } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { EmailNotVerified, Unauthorized } from "../api/errors";
import { dialect } from "../db/dialect";
import * as schema from "../db/schema";
import type { Role } from "../domain/roles";
import { isLocale } from "../i18n/locales";
import { requestTranslator } from "../i18n/server";
import { Db, requestDatabase } from "./db";
import { instanceUrl, trustedOrigins } from "./instance";
import { capturedMail, type Mail, Mailer, resetPasswordMail, verifyEmailMail } from "./mailer";
import { asRole, ensurePersonalWorkspace, isMember, listWorkspaces, memberRole } from "./workspaces";

/** OAuth scopes the MCP server understands. Write implies read. */
export const McpScope = { read: "content:read", write: "content:write" } as const;

/** Access-token claim naming the workspace the user picked on the consent screen. */
export const WORKSPACE_CLAIM = "https://kladdecms.com/workspace";

/** The MCP endpoint's resource identifier (RFC 8707 / RFC 9728): the URL MCP clients connect to. */
export const mcpResource = (env: Env) => new URL("/mcp", instanceUrl(env)).href;

const isIpLiteral = (hostname: string) => /^\[.*\]$/.test(hostname) || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);

/**
 * Transport for Client ID Metadata Documents. Workers fetch() leaves from Cloudflare's edge, which
 * resolves DNS itself and cannot reach private or special-use networks, so the SSRF guarantees the
 * CIMD plugin asks for hold at the runtime boundary. This adds what the edge does not: HTTPS only,
 * no IP-literal hosts, and no redirects.
 */
const fetchClientMetadataResource: ClientMetadataResourceFetch = (input, init) => {
  const request = new Request(input, init);
  const { protocol, hostname } = new URL(request.url);
  if (protocol !== "https:" || isIpLiteral(hostname)) {
    throw new Error("Client metadata must be served over HTTPS from a host name");
  }
  return fetch(request, { redirect: "manual" });
};

/** Cloud mode (IS_CLOUD_INSTANCE=true): open sign-up with required email verification. Otherwise self-hosted. */
export const isCloudInstance = (env: Pick<Env, "IS_CLOUD_INSTANCE">) =>
  env.IS_CLOUD_INSTANCE?.trim().toLowerCase() === "true";

/**
 * Set while an invitation creates its invitee's account: the invited address. Holding the link from
 * that inbox proves the address, so the account starts verified, even where sign-up is otherwise closed,
 * and joins the inviting workspace instead of getting a personal one.
 */
const invitedSignUp = new AsyncLocalStorage<string>();

const isInvitedEmail = (email: string) => invitedSignUp.getStore()?.toLowerCase() === email.trim().toLowerCase();

const isAdminEmail = (env: Env, email: string) => email.trim().toLowerCase() === env.ADMIN_EMAIL.trim().toLowerCase();

/** Whether this instance sends mail at all (an EMAIL binding with MAIL_FROM, or the test capture). */
export const mailEnabled = (env: Env) => env.MAIL_TRANSPORT === "capture" || Boolean(env.EMAIL && env.MAIL_FROM);

const mailerLayer = (env: Env) =>
  env.MAIL_TRANSPORT === "capture"
    ? Mailer.capture(capturedMail)
    : env.EMAIL && env.MAIL_FROM
      ? Mailer.cloudflare(env.EMAIL, env.MAIL_FROM)
      : Mailer.disabled;

export const sendMail = (env: Env, mail: Mail) =>
  Effect.runPromise(
    Mailer.use((mailer) => mailer.send(mail)).pipe(
      Effect.tapError((error) => Effect.logError("Sending mail failed", error.code, error.message)),
      Effect.provide(mailerLayer(env)),
    ),
  );

/** Mail goes out in the recipient's saved language, else the one the request that sent it was in. */
export const translatorFor = async (user: { readonly email: string; readonly language?: unknown }, request?: Request) =>
  (await requestTranslator(request, user.language)).t;

const build = (env: Env) => {
  const db = requestDatabase(env);
  const cloud = isCloudInstance(env);
  return betterAuth({
    baseURL: instanceUrl(env),
    trustedOrigins: trustedOrigins(env),
    secret: env.BETTER_AUTH_SECRET,
    basePath: "/api/auth",
    disabledPaths: ["/token"],
    database: drizzleAdapter(db, { provider: dialect.authProvider, schema }),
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
      sendVerificationEmail: async ({ user, url }, request) => {
        if (user.emailVerified) return;
        await sendMail(env, verifyEmailMail(user.email, url, await translatorFor(user, request)));
      },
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
            if (isInvitedEmail(user.email)) {
              return { data: { ...user, emailVerified: true, isInstanceAdmin: isAdminEmail(env, user.email) } };
            }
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
            if (!isInvitedEmail(user.email)) await ensurePersonalWorkspace(db, user);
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
            // The invitee's account joins the inviting workspace right after; its next session lands there.
            if (!user || isInvitedEmail(user.email)) return;
            const activeOrganizationId = await ensurePersonalWorkspace(db, user);
            return { data: { ...session, activeOrganizationId } };
          },
        },
      },
    },
    plugins: [
      organization({ allowUserToCreateOrganization: false }),
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: mcpResource(env),
        loginPage: "/oauth/sign-in",
        consentPage: "/oauth/consent",
        scopes: ["offline_access", McpScope.read, McpScope.write],
        accessTokenExpiresIn: 600,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: ["offline_access", McpScope.read, McpScope.write],
        postLogin: {
          page: "/oauth/consent",
          shouldRedirect: () => false,
          consentReferenceId: ({ session }) =>
            typeof session.activeOrganizationId === "string" ? session.activeOrganizationId : undefined,
        },
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!referenceId || !user || !(await isMember(db, user.id, referenceId))) {
            throw new APIError("FORBIDDEN", { message: "The authorized workspace is no longer available" });
          }
          return { [WORKSPACE_CLAIM]: referenceId };
        },
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
};

export type AuthInstance = ReturnType<typeof build>;

/**
 * Creates the invitee's account with the invited address. It starts verified, since the link came
 * from that inbox, and gets no personal workspace: the caller adds it to the inviting one.
 */
export const createInvitedAccount = async (
  env: Env,
  input: { readonly email: string; readonly name: string; readonly password: string },
) => {
  const { user } = await invitedSignUp.run(input.email, () =>
    createAuth(env).api.signUpEmail({ body: { email: input.email, name: input.name, password: input.password } }),
  );
  return { id: user.id, email: user.email };
};

/** Signs in with email and password and returns the new session's Set-Cookie headers. */
export const signInHeaders = async (env: Env, request: Request, email: string, password: string) => {
  const { headers } = await createAuth(env).api.signInEmail({
    body: { email, password },
    headers: request.headers,
    returnHeaders: true,
  });
  return headers;
};

const instances = new WeakMap<Env, Map<string, AuthInstance>>();

/**
 * Better Auth for users (email + password) with one personal workspace each (organization plugin).
 * Self-hosted: only ADMIN_EMAIL can sign up, once. Cloud: anyone can, after verifying their email.
 * One instance per isolate, env and instance URL (which follows the request's origin without BETTER_AUTH_URL).
 */
export const createAuth = (env: Env): AuthInstance => {
  let byUrl = instances.get(env);
  if (!byUrl) {
    byUrl = new Map();
    instances.set(env, byUrl);
  }
  const url = instanceUrl(env);
  let auth = byUrl.get(url);
  if (!auth) {
    auth = build(env);
    byUrl.set(url, auth);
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
  readonly role: Role;
}

export interface WorkspaceSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role: Role;
  /** History, branches and change requests are on (see Settings → Workspace). */
  readonly versionControl: boolean;
}

export class Auth extends Context.Service<
  Auth,
  {
    /** Whether this is a cloud instance and whether sign-up is open right now. */
    readonly instance: Effect.Effect<{ readonly cloud: boolean; readonly signupOpen: boolean }>;
    /** The signed-in user, or Unauthorized. In cloud mode an unverified email is EmailNotVerified. */
    readonly requireUser: Effect.Effect<SessionUser, Unauthorized | EmailNotVerified>;
    /** The signed-in user and the workspace they act in, checked against their memberships. */
    readonly requireMember: Effect.Effect<Membership, Unauthorized | EmailNotVerified>;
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
            .run((d) => listWorkspaces(d, userId))
            .pipe(
              Effect.orDie,
              Effect.map((rows) => rows.map((row) => ({ ...row, role: asRole(row.role) }))),
            );

        const requireUser: Effect.Effect<SessionUser, Unauthorized | EmailNotVerified> = yield* Effect.cached(
          Effect.gen(function* () {
            const session = yield* Effect.promise(() => createAuth(env).api.getSession({ headers }));
            if (!session) return yield* new Unauthorized({ message: "Sign in to use the admin API" });
            if (cloud && !session.user.emailVerified) {
              return yield* new EmailNotVerified({ message: "Verify your email address first" });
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

        const requireMember: Effect.Effect<Membership, Unauthorized | EmailNotVerified> = yield* Effect.cached(
          Effect.gen(function* () {
            const user = yield* requireUser;
            const active = user.activeWorkspaceId;
            const role = active ? yield* db.run((d) => memberRole(d, user.id, active)).pipe(Effect.orDie) : undefined;
            if (active && role) return { user, workspaceId: active, role };
            const [first] = yield* workspaces(user.id);
            if (first) return { user, workspaceId: first.id, role: first.role };
            // Removed from (or left) their last workspace: they get a personal one back, as at sign-up.
            const personal = yield* db.run((d) => ensurePersonalWorkspace(d, user)).pipe(Effect.orDie);
            return { user, workspaceId: personal, role: "owner" as const };
          }),
        );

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
