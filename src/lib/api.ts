import { redirect } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import type { FieldDefinition } from "../domain/fields";

export type { FieldDefinition };
export type FieldType = FieldDefinition["type"];
export type EntryStatus = "draft" | "published";

export interface Collection {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly fields: ReadonlyArray<FieldDefinition>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly entryCount?: number;
}

export interface Entry {
  readonly id: string;
  readonly collection: string;
  readonly slug: string;
  readonly status: EntryStatus;
  readonly data: Record<string, unknown>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly publishedAt: string | null;
}

export interface Page<T> {
  readonly data: ReadonlyArray<T>;
  readonly nextCursor: string | null;
  readonly total?: number;
}

export interface AdminUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

export interface Workspace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role: string;
}

/** The signed-in user and their workspaces. Self-hosted instances without tenancy have no workspaces. */
export interface Session {
  readonly user: AdminUser & { readonly isInstanceAdmin?: boolean };
  readonly workspaces: ReadonlyArray<Workspace>;
  readonly activeWorkspaceId: string | null;
}

export interface Instance {
  readonly cloud: boolean;
  readonly signupOpen: boolean;
}

export interface DnsRecord {
  readonly type: "CNAME" | "TXT" | "HTTP";
  readonly name: string;
  readonly value: string;
  readonly purpose: "routing" | "ownership" | "certificate";
}

export interface CustomDomain {
  readonly id: string;
  readonly hostname: string;
  readonly status: "pending" | "active" | "error";
  readonly sslStatus: string | null;
  readonly records: ReadonlyArray<DnsRecord>;
  readonly errors: ReadonlyArray<string>;
  readonly checkedAt: string | null;
  readonly createdAt: string;
}

export interface Issue {
  readonly path: string;
  readonly message: string;
}

/** A non-2xx API response, carrying the API's error code and per-field issues. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues: ReadonlyArray<Issue> = [],
  ) {
    super(message);
  }
}

interface Init {
  readonly method?: "GET" | "POST" | "PATCH" | "DELETE";
  readonly body?: unknown;
}

/**
 * In the browser this is fetch. During SSR it calls the Hono app in-process with the incoming
 * request's cookies, so server-rendered loaders never make a network hop to their own Worker.
 */
const send = createIsomorphicFn()
  .server(async (path: string, init: RequestInit) => {
    const [{ app: api }, { env }, { getRequest }] = await Promise.all([
      import("../api/app"),
      import("cloudflare:workers"),
      import("@tanstack/react-start/server"),
    ]);
    const incoming = getRequest();
    const headers = new Headers(init.headers);
    const cookie = incoming.headers.get("cookie");
    if (cookie) headers.set("cookie", cookie);
    headers.set("origin", new URL(incoming.url).origin);
    return api.fetch(new Request(new URL(path, incoming.url), { ...init, headers }), env);
  })
  .client((path: string, init: RequestInit) => fetch(path, { ...init, credentials: "same-origin" }));

export async function request<T>(path: string, init: Init = {}): Promise<T> {
  const response = await send(path, {
    method: init.method ?? "GET",
    headers: init.body === undefined ? {} : { "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  if (response.status === 204) return undefined as T;
  type ErrorShape = { code?: string; message?: string; issues?: ReadonlyArray<Issue> };
  const body = (await response.json().catch(() => null)) as ({ error?: ErrorShape } & ErrorShape) | null;
  if (!response.ok) {
    const error = body?.error ?? body;
    throw new ApiError(
      response.status,
      error?.code ?? "internal",
      error?.message ?? "Something went wrong",
      error?.issues ?? [],
    );
  }
  return body as T;
}

const admin = "/api/v1/admin";
const enc = encodeURIComponent;

export interface EntryInput {
  readonly slug: string;
  readonly data: Record<string, unknown>;
}

export interface CollectionInput {
  readonly slug: string;
  readonly name: string;
  readonly fields: ReadonlyArray<FieldDefinition>;
}

export const api = {
  session: async (): Promise<Session> => {
    const [tenancy, legacy] = await Promise.allSettled([
      request<Session>("/api/v1/me"),
      request<AdminUser>(`${admin}/me`),
    ]);
    if (tenancy.status === "fulfilled") return tenancy.value;
    if (legacy.status === "fulfilled") return { user: legacy.value, workspaces: [], activeWorkspaceId: null };
    throw tenancy.reason instanceof ApiError && tenancy.reason.status !== 404 ? tenancy.reason : legacy.reason;
  },
  instance: () =>
    request<Instance>("/api/v1/instance").catch((error) => {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }),
  customDomains: () =>
    request<{ data: ReadonlyArray<CustomDomain>; limit: number }>(`${admin}/custom-domains`).then((r) => r.data),
  addCustomDomain: (hostname: string) =>
    request<CustomDomain>(`${admin}/custom-domains`, { method: "POST", body: { hostname } }),
  refreshCustomDomain: (id: string) =>
    request<CustomDomain>(`${admin}/custom-domains/${enc(id)}/refresh`, { method: "POST" }),
  removeCustomDomain: (id: string) => request<void>(`${admin}/custom-domains/${enc(id)}`, { method: "DELETE" }),
  setActiveWorkspace: (organizationId: string) =>
    request<unknown>("/api/auth/organization/set-active", { method: "POST", body: { organizationId } }),
  collections: () => request<{ data: ReadonlyArray<Collection> }>(`${admin}/collections`).then((r) => r.data),
  createCollection: (input: CollectionInput) =>
    request<Collection>(`${admin}/collections`, { method: "POST", body: input }),
  updateCollection: (slug: string, input: Omit<CollectionInput, "slug">) =>
    request<Collection>(`${admin}/collections/${enc(slug)}`, { method: "PATCH", body: input }),
  deleteCollection: (slug: string) => request<void>(`${admin}/collections/${enc(slug)}`, { method: "DELETE" }),
  entries: (collection: string, query: { status?: EntryStatus; cursor?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (query.status) params.set("status", query.status);
    if (query.cursor) params.set("cursor", query.cursor);
    params.set("limit", String(query.limit ?? 25));
    return request<Page<Entry>>(`${admin}/collections/${enc(collection)}/entries?${params}`);
  },
  entry: (id: string) => request<Entry>(`${admin}/entries/${enc(id)}`),
  createEntry: (collection: string, input: EntryInput) =>
    request<Entry>(`${admin}/collections/${enc(collection)}/entries`, { method: "POST", body: input }),
  updateEntry: (id: string, input: EntryInput) =>
    request<Entry>(`${admin}/entries/${enc(id)}`, { method: "PATCH", body: input }),
  deleteEntry: (id: string) => request<void>(`${admin}/entries/${enc(id)}`, { method: "DELETE" }),
  publish: (id: string) => request<Entry>(`${admin}/entries/${enc(id)}/publish`, { method: "POST" }),
  unpublish: (id: string) => request<Entry>(`${admin}/entries/${enc(id)}/unpublish`, { method: "POST" }),
  signIn: (email: string, password: string) =>
    request<unknown>("/api/auth/sign-in/email", { method: "POST", body: { email, password } }),
  signUp: (name: string, email: string, password: string, callbackURL = "/verified") =>
    request<{ token: string | null }>("/api/auth/sign-up/email", {
      method: "POST",
      body: { name, email, password, callbackURL },
    }),
  authSession: () =>
    request<{ user: { email: string; emailVerified?: boolean } } | null>("/api/auth/get-session").catch(() => null),
  signOut: () => request<unknown>("/api/auth/sign-out", { method: "POST", body: {} }),
  updateUser: (input: { readonly name: string }) =>
    request<unknown>("/api/auth/update-user", { method: "POST", body: input }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<unknown>("/api/auth/change-password", { method: "POST", body: { currentPassword, newPassword } }),
  requestPasswordReset: (email: string, redirectTo: string) =>
    request<unknown>("/api/auth/request-password-reset", { method: "POST", body: { email, redirectTo } }),
  resetPassword: (token: string, newPassword: string) =>
    request<unknown>("/api/auth/reset-password", { method: "POST", body: { token, newPassword } }),
  sendVerificationEmail: (email: string, callbackURL: string) =>
    request<unknown>("/api/auth/send-verification-email", { method: "POST", body: { email, callbackURL } }),
};

/** Issues for one field path, e.g. "body.data.title" or "body.slug". */
export const issuesByPath = (error: unknown): Record<string, string> => {
  if (!(error instanceof ApiError)) return {};
  return Object.fromEntries(error.issues.map((issue) => [issue.path, issue.message]));
};

/**
 * The account exists but its email isn't verified yet: Better Auth's sign-in says EMAIL_NOT_VERIFIED,
 * the admin API answers 403 "Verify your email address first".
 */
export const isUnverified = (error: unknown) =>
  error instanceof ApiError &&
  (error.code.toUpperCase() === "EMAIL_NOT_VERIFIED" ||
    (error.status === 403 && /verify your email/i.test(error.message)));

/** Awaits a loader request and sends a signed-out visitor to the sign-in page. */
export async function signedIn<T>(promise: Promise<T>): Promise<T> {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw redirect({ to: "/sign-in" });
    if (isUnverified(error)) throw redirect({ to: "/verify-email" });
    throw error;
  }
}

/** Base path of the public read API, scoped to the active workspace when the instance has tenancy. */
export const publicApiBase = (session: Session) => {
  const active = session.workspaces.find((workspace) => workspace.id === session.activeWorkspaceId);
  return active ? `/api/v1/w/${active.slug}` : "/api/v1";
};
