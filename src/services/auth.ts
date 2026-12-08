import { cimd } from "@better-auth/cimd";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { mcp } from "@better-auth/mcp";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { jwt } from "better-auth/plugins";
import { count } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { Unauthorized } from "../api/errors";
import * as schema from "../db/schema";
import { createDb } from "./db";

/** OAuth scopes the MCP server understands. Write implies read. */
export const McpScope = { read: "content:read", write: "content:write" } as const;

/** The MCP endpoint's resource identifier (RFC 8707 / RFC 9728): the URL MCP clients connect to. */
export const mcpResource = (env: Env) => new URL("/mcp", env.BETTER_AUTH_URL).href;

const isIpLiteral = (hostname: string) => /^\[.*\]$/.test(hostname) || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname);

/**
 * Transport for Client ID Metadata Documents. Workers fetch() leaves from Cloudflare's edge, which
 * resolves DNS itself and cannot reach private or special-use networks, so the SSRF guarantees the
 * CIMD plugin asks for hold at the runtime boundary. Here we only add what the edge does not:
 * HTTPS only, no IP-literal hosts, and no redirects.
 */
const fetchClientMetadataResource: ClientMetadataResourceFetch = (input, init) => {
  const request = new Request(input, init);
  const { protocol, hostname } = new URL(request.url);
  if (protocol !== "https:" || isIpLiteral(hostname)) {
    throw new Error("Client metadata must be served over HTTPS from a host name");
  }
  return fetch(request, { redirect: "manual" });
};

const build = (env: Env) => {
  const db = createDb(env.DB);
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    basePath: "/api/auth",
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    emailAndPassword: { enabled: true },
    disabledPaths: ["/token"],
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
    plugins: [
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
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
};

export type AuthInstance = ReturnType<typeof build>;

const instances = new WeakMap<Env, AuthInstance>();

/**
 * Better Auth for the admin user (email + password) and the OAuth 2.1 authorization server for MCP
 * clients. Sign-up only accepts ADMIN_EMAIL and only until the first user exists; that user is the
 * admin. One instance per isolate and env, so the provider's startup work runs once.
 */
export const createAuth = (env: Env): AuthInstance => {
  let auth = instances.get(env);
  if (!auth) {
    auth = build(env);
    instances.set(env, auth);
  }
  return auth;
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
