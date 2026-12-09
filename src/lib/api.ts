import { redirect } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import type { FieldDefinition, MediaKind } from "../domain/fields";
import type { Snapshot } from "../domain/history";
import { mimeOf } from "../domain/media";
import type { DocPlan, Resolutions } from "../domain/merge";

export type { FieldDefinition, MediaKind };
export type FieldType = FieldDefinition["type"];
export type EntryStatus = "draft" | "published";

export interface Collection {
  readonly id: string;
  /** The project it belongs to. */
  readonly projectId: string;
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

export interface MediaItem {
  readonly id: string;
  readonly filename: string;
  readonly mime: string;
  readonly size: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly alt: string | null;
  /** The project it was uploaded in; null when that project is gone. */
  readonly projectId: string | null;
  readonly url: string;
  readonly createdAt: string;
}

export interface MediaUsage {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly status: EntryStatus;
  readonly collection: string;
  readonly collectionName: string;
  /** The entry's project, so the admin can switch to it before opening the entry. */
  readonly projectId: string;
  readonly fields: ReadonlyArray<string>;
}

export interface MediaStorage {
  readonly usedBytes: number;
  readonly quotaBytes: number;
  readonly maxFileBytes: number;
}

export interface MediaPage extends Page<MediaItem> {
  readonly total: number;
  readonly storage: MediaStorage;
}

export interface MediaQuery {
  readonly q?: string | undefined;
  readonly kind?: MediaKind | undefined;
  /** Only files uploaded in this project. */
  readonly projectId?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number;
}

export type CommitOp = "create" | "update" | "publish" | "unpublish" | "delete" | "restore" | "merge";

/** One saved version of an entry or a collection's schema. */
export interface CommitSummary {
  readonly id: string;
  readonly kind: "entry" | "collection";
  readonly targetId: string;
  readonly parentId: string | null;
  readonly sourceId: string | null;
  readonly op: CommitOp;
  readonly message: string | null;
  readonly fields: ReadonlyArray<string>;
  readonly author: { readonly id: string; readonly name: string } | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EntrySnapshot {
  readonly slug: string;
  readonly status: EntryStatus;
  readonly publishedAt: string | null;
  readonly data: Record<string, unknown>;
}

export interface CollectionSnapshot {
  readonly slug: string;
  readonly name: string;
  readonly fields: ReadonlyArray<FieldDefinition>;
}

export interface Commit extends CommitSummary {
  readonly snapshot: EntrySnapshot | CollectionSnapshot;
}

export interface Branch {
  readonly id: string;
  readonly name: string;
}

export interface BranchSummary extends Branch {
  readonly createdAt: string;
  readonly createdBy: { readonly id: string; readonly name: string } | null;
  /** Documents (entries and collections) changed on the branch. */
  readonly changes: number;
}

export interface PreviewToken {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

export interface Person {
  readonly id: string;
  readonly name: string;
}

export type ChangeRequestStatus = "open" | "merged" | "closed";

export interface ChangeRequestSummary {
  readonly number: number;
  readonly title: string;
  readonly status: ChangeRequestStatus;
  readonly branch: string;
  readonly branchExists: boolean;
  readonly author: Person | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mergedAt: string | null;
  readonly comments: number;
  readonly approvals: ReadonlyArray<Person>;
}

/** One document in a change request, as the server planned its merge (see domain/merge). */
export type ChangeRequestDoc = DocPlan & {
  readonly base: Snapshot | undefined;
  readonly mainMoved: boolean;
  readonly collection: {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly fields: ReadonlyArray<FieldDefinition>;
    /** The collection's project; null on a server from before projects. */
    readonly project?: { readonly id: string; readonly slug: string; readonly name: string } | null;
  } | null;
};

export interface ChangeRequest extends ChangeRequestSummary {
  readonly description: string;
  readonly mergedBy: Person | null;
  readonly events: ReadonlyArray<{
    readonly id: string;
    readonly kind: "comment" | "approve" | "merge" | "close" | "reopen";
    readonly body: string;
    readonly author: Person | null;
    readonly createdAt: string;
  }>;
  readonly docs: ReadonlyArray<ChangeRequestDoc>;
  readonly unresolved: number;
}

/** A site or app inside a workspace; it holds collections and their entries. */
export interface Project {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
  /** Every workspace has one default project: it can be renamed but not deleted, and old paths serve it. */
  readonly isDefault: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectSummary extends Project {
  readonly collectionCount: number;
  readonly entryCount: number;
  /** Published entries: what a custom domain serving this project returns. */
  readonly publishedCount: number;
}

export interface ProjectList {
  readonly data: ReadonlyArray<ProjectSummary>;
  /** The project the admin works in (the `kladde_project` cookie, else the default one). */
  readonly current: ProjectSummary | null;
}

export interface ProjectInput {
  readonly slug: string;
  readonly name: string;
  readonly description?: string | null;
}

export interface AdminUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

export type Role = "owner" | "admin" | "member";

export interface Workspace {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role: Role;
  readonly versionControl: boolean;
}

export interface WorkspaceSettings {
  readonly versionControl: boolean;
  readonly canManage: boolean;
  readonly openBranches: ReadonlyArray<{ readonly name: string; readonly request: number | null }>;
  readonly openRequests: ReadonlyArray<{ readonly number: number; readonly title: string }>;
}

/** The signed-in user and their workspaces. Self-hosted instances without tenancy have no workspaces. */
export interface Session {
  readonly user: AdminUser & { readonly isInstanceAdmin?: boolean };
  readonly workspaces: ReadonlyArray<Workspace>;
  readonly activeWorkspaceId: string | null;
  /** The active workspace's plan on the cloud instance; null when no plan applies (self-hosted, exempt). */
  readonly plan?: "free" | "pro" | null;
  /** Billing runs on this instance (cloud with Polar configured). */
  readonly billing?: boolean;
}

/** The signed-in user's role in the active workspace (an instance without workspaces has its one admin). */
export const roleIn = (session: Session): Role =>
  session.workspaces.find((workspace) => workspace.id === session.activeWorkspaceId)?.role ??
  (session.workspaces.length === 0 ? "owner" : "member");

export type Currency = "usd" | "eur" | "dkk";
export type BillingInterval = "month" | "year";

/** Settings → Plan & billing. */
export interface Billing {
  readonly enabled: boolean;
  readonly billed: boolean;
  readonly exempt: boolean;
  readonly plan: "free" | "pro";
  readonly limits: {
    readonly entries: number | null;
    readonly storageBytes: number;
    readonly customDomains: number;
    readonly branches: boolean;
    readonly requests: number | null;
    readonly mediaEgress: number | null;
  };
  readonly usage: {
    readonly entries: number;
    readonly storageBytes: number;
    readonly requests: number;
    readonly mediaEgress: number;
  };
  readonly subscription: {
    readonly interval: BillingInterval | null;
    readonly status: string;
    readonly currentPeriodEnd: string | null;
    readonly cancelAtPeriodEnd: boolean;
  } | null;
  readonly canManage: boolean;
  /** Suggested from the visitor's country: DK → dkk, EU/EEA → eur, else usd. */
  readonly currency: Currency;
  readonly prices: Record<Currency, Record<BillingInterval, number>>;
}

/** An MCP client (AI assistant) the user authorised for the active workspace. */
export interface ConnectedApp {
  readonly clientId: string;
  readonly name: string;
  readonly uri: string | null;
  readonly scopes: ReadonlyArray<string>;
  readonly connectedAt: string;
  readonly lastUsedAt: string | null;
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
  /** The project it serves; null is the workspace's default project. */
  readonly projectId: string | null;
}

export interface Issue {
  readonly path: string;
  readonly message: string;
}

/** A non-2xx API response, carrying the API's error code and per-field issues. */
export type PlanLimitKind = "entries" | "storage" | "custom_domains" | "branches" | "preview_tokens" | "members";

export interface Member {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
  readonly joinedAt: string;
}

export interface Invitation {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
  readonly invitedBy: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly url: string;
}

/** Settings → Members. */
export interface MemberList {
  readonly members: ReadonlyArray<Member>;
  readonly invitations: ReadonlyArray<Invitation>;
  /** People the plan allows, pending invitations included; null is unlimited. */
  readonly limit: number | null;
  readonly used: number;
  readonly role: Role;
}

export interface WorkspaceLine {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

/** Settings → Account → Delete account: what happens to each workspace. */
export interface DeletionPlan {
  readonly deletes: ReadonlyArray<WorkspaceLine & { readonly entries: number; readonly mediaBytes: number }>;
  readonly leaves: ReadonlyArray<WorkspaceLine>;
  readonly blockers: ReadonlyArray<WorkspaceLine>;
}

/** The invitation page, before anyone signs in. */
export interface InvitationDetails {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
  readonly workspace: { readonly id: string; readonly name: string };
  readonly invitedBy: string | null;
  readonly status: "pending" | "accepted" | "canceled" | "expired";
  readonly expiresAt: string;
  readonly hasAccount: boolean;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues: ReadonlyArray<Issue> = [],
    /** plan_limit only: which limit the action hit. */
    readonly limit?: PlanLimitKind,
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
  type ErrorShape = { code?: string; message?: string; issues?: ReadonlyArray<Issue>; limit?: PlanLimitKind };
  const body = (await response.json().catch(() => null)) as ({ error?: ErrorShape } & ErrorShape) | null;
  if (!response.ok) {
    const error = body?.error ?? body;
    throw new ApiError(
      response.status,
      error?.code ?? "internal",
      error?.message ?? "Something went wrong",
      error?.issues ?? [],
      error?.limit,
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

const pageParams = (query: { cursor?: string; limit?: number }) => {
  const params = new URLSearchParams({ limit: String(query.limit ?? 50) });
  if (query.cursor) params.set("cursor", query.cursor);
  return params;
};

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
  /** Points a domain at a project by slug; null is the default project. */
  setCustomDomainProject: (id: string, project: string | null) =>
    request<CustomDomain>(`${admin}/custom-domains/${enc(id)}`, { method: "PATCH", body: { project } }),
  deletionPlan: () => request<DeletionPlan>("/api/v1/account/deletion"),
  deleteAccount: (email: string, password: string) =>
    request<{ deleting: true }>("/api/v1/account/deletion", { method: "POST", body: { email, password } }),
  members: () => request<MemberList>(`${admin}/members`),
  inviteMember: (email: string, role: Role) =>
    request<Invitation & { emailSent: boolean }>(`${admin}/members/invitations`, {
      method: "POST",
      body: { email, role },
    }),
  revokeInvitation: (id: string) => request<void>(`${admin}/members/invitations/${enc(id)}`, { method: "DELETE" }),
  changeMemberRole: (id: string, role: Role) =>
    request<Member>(`${admin}/members/${enc(id)}`, { method: "PATCH", body: { role } }),
  removeMember: (id: string) => request<void>(`${admin}/members/${enc(id)}`, { method: "DELETE" }),
  leaveWorkspace: () => request<void>(`${admin}/members/leave`, { method: "POST" }),
  invitation: (id: string) => request<InvitationDetails>(`/api/v1/invitations/${enc(id)}`),
  acceptInvitation: (id: string) =>
    request<{ workspaceId: string }>(`/api/v1/invitations/${enc(id)}/accept`, { method: "POST" }),
  signUpInvited: (id: string, name: string, password: string) =>
    request<{ workspaceId: string }>(`/api/v1/invitations/${enc(id)}/sign-up`, {
      method: "POST",
      body: { name, password },
    }),
  setActiveWorkspace: (organizationId: string) =>
    request<unknown>("/api/auth/organization/set-active", { method: "POST", body: { organizationId } }),
  projects: () => request<ProjectList>(`${admin}/projects`),
  createProject: (input: ProjectInput) => request<Project>(`${admin}/projects`, { method: "POST", body: input }),
  updateProject: (slug: string, input: Partial<ProjectInput>) =>
    request<Project>(`${admin}/projects/${enc(slug)}`, { method: "PATCH", body: input }),
  /** Deletes a project with its collections and entries; `confirm` is its exact name. */
  deleteProject: (slug: string, confirm: string) =>
    request<void>(`${admin}/projects/${enc(slug)}?confirm=${enc(confirm)}`, { method: "DELETE" }),
  /** Switches the project the admin works in (null is the default project); it is kept in a cookie. */
  switchProject: (slug: string | null) =>
    request<{ current: Project }>(`${admin}/project`, { method: "POST", body: { slug } }),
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
  entryCommits: (id: string, query: { cursor?: string; limit?: number } = {}) =>
    request<Page<CommitSummary>>(`${admin}/entries/${enc(id)}/commits?${pageParams(query)}`),
  collectionCommits: (slug: string, query: { cursor?: string; limit?: number } = {}) =>
    request<Page<CommitSummary>>(`${admin}/collections/${enc(slug)}/commits?${pageParams(query)}`),
  commit: (id: string) => request<Commit>(`${admin}/commits/${enc(id)}`),
  branches: () => request<{ data: ReadonlyArray<BranchSummary>; current: Branch | null }>(`${admin}/branches`),
  createBranch: (name: string) => request<Branch>(`${admin}/branches`, { method: "POST", body: { name } }),
  deleteBranch: (name: string) => request<void>(`${admin}/branches/${enc(name)}`, { method: "DELETE" }),
  /** Switches the branch the admin works on (null is main); it is kept in a cookie. */
  switchBranch: (name: string | null) =>
    request<{ current: Branch | null }>(`${admin}/branch`, { method: "POST", body: { name } }),
  previewTokens: () => request<{ data: ReadonlyArray<PreviewToken> }>(`${admin}/preview-tokens`).then((r) => r.data),
  createPreviewToken: (name: string) =>
    request<PreviewToken & { readonly token: string }>(`${admin}/preview-tokens`, { method: "POST", body: { name } }),
  revokePreviewToken: (id: string) => request<void>(`${admin}/preview-tokens/${enc(id)}`, { method: "DELETE" }),
  billing: () => request<Billing>(`${admin}/billing`),
  billingCheckout: (interval: BillingInterval, currency: Currency) =>
    request<{ url: string }>(`${admin}/billing/checkout`, { method: "POST", body: { interval, currency } }),
  billingPortal: () => request<{ url: string }>(`${admin}/billing/portal`, { method: "POST" }),
  workspaceSettings: () => request<WorkspaceSettings>(`${admin}/workspace`),
  setVersionControl: (versionControl: boolean) =>
    request<WorkspaceSettings>(`${admin}/workspace`, { method: "PATCH", body: { versionControl } }),
  changeRequests: (status: ChangeRequestStatus = "open") =>
    request<{ data: ReadonlyArray<ChangeRequestSummary> }>(`${admin}/change-requests?status=${status}`).then(
      (r) => r.data,
    ),
  changeRequest: (number: number) => request<ChangeRequest>(`${admin}/change-requests/${number}`),
  openChangeRequest: (input: { readonly branch: string; readonly title: string; readonly description?: string }) =>
    request<ChangeRequestSummary>(`${admin}/change-requests`, { method: "POST", body: input }),
  commentOnChangeRequest: (number: number, body: string) =>
    request<void>(`${admin}/change-requests/${number}/comments`, { method: "POST", body: { body } }),
  approveChangeRequest: (number: number) =>
    request<void>(`${admin}/change-requests/${number}/approve`, { method: "POST" }),
  setChangeRequestOpen: (number: number, open: boolean) =>
    request<void>(`${admin}/change-requests/${number}/${open ? "reopen" : "close"}`, { method: "POST" }),
  mergeChangeRequest: (number: number, resolutions: Resolutions) =>
    request<ChangeRequest>(`${admin}/change-requests/${number}/merge`, { method: "POST", body: { resolutions } }),
  restoreEntry: (id: string, commit: string) =>
    request<Entry>(`${admin}/entries/${enc(id)}/restore`, { method: "POST", body: { commit } }),
  restoreCollection: (slug: string, commit: string) =>
    request<Collection>(`${admin}/collections/${enc(slug)}/restore`, { method: "POST", body: { commit } }),
  createEntry: (collection: string, input: EntryInput) =>
    request<Entry>(`${admin}/collections/${enc(collection)}/entries`, { method: "POST", body: input }),
  updateEntry: (id: string, input: EntryInput) =>
    request<Entry>(`${admin}/entries/${enc(id)}`, { method: "PATCH", body: input }),
  deleteEntry: (id: string) => request<void>(`${admin}/entries/${enc(id)}`, { method: "DELETE" }),
  publish: (id: string) => request<Entry>(`${admin}/entries/${enc(id)}/publish`, { method: "POST" }),
  unpublish: (id: string) => request<Entry>(`${admin}/entries/${enc(id)}/unpublish`, { method: "POST" }),
  connectedApps: () => request<{ data: ReadonlyArray<ConnectedApp> }>(`${admin}/connected-apps`).then((r) => r.data),
  revokeConnectedApp: (clientId: string) =>
    request<void>(`${admin}/connected-apps/${enc(clientId)}`, { method: "DELETE" }),
  media: (query: MediaQuery = {}) => {
    const params = new URLSearchParams();
    if (query.q?.trim()) params.set("q", query.q.trim());
    if (query.kind) params.set("kind", query.kind);
    if (query.projectId) params.set("projectId", query.projectId);
    if (query.cursor) params.set("cursor", query.cursor);
    params.set("limit", String(query.limit ?? 60));
    return request<MediaPage>(`${admin}/media?${params}`);
  },
  mediaItem: (id: string) =>
    request<MediaItem & { readonly usage: ReadonlyArray<MediaUsage> }>(`${admin}/media/${enc(id)}`),
  updateMedia: (id: string, input: { readonly alt: string | null }) =>
    request<MediaItem>(`${admin}/media/${enc(id)}`, { method: "PATCH", body: input }),
  deleteMedia: (id: string, force = false) =>
    request<void>(`${admin}/media/${enc(id)}${force ? "?force=true" : ""}`, { method: "DELETE" }),
  /** Streams one file as the request body. XHR, because fetch can't report upload progress. */
  uploadMedia: (file: File, onProgress: (fraction: number) => void) =>
    new Promise<MediaItem>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${admin}/media?filename=${enc(file.name)}`);
      xhr.setRequestHeader("content-type", mimeOf(file.name, file.type) || "application/octet-stream");
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(event.loaded / event.total);
      };
      xhr.onload = () => {
        type ErrorShape = { error?: { code?: string; message?: string; issues?: ReadonlyArray<Issue> } };
        let body: unknown = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {}
        if (xhr.status >= 200 && xhr.status < 300) return resolve(body as MediaItem);
        const error = (body as ErrorShape | null)?.error;
        reject(
          new ApiError(
            xhr.status,
            error?.code ?? "internal",
            error?.issues?.[0]?.message ?? error?.message ?? "Upload failed",
            error?.issues ?? [],
          ),
        );
      };
      xhr.onerror = () => reject(new ApiError(0, "network", "Upload failed. Check your connection."));
      xhr.send(file);
    }),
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
  updateUser: (input: { readonly name?: string; readonly language?: string | null }) =>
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
