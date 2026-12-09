import { and, count, eq, sql, sum } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { PlanLimit } from "../api/errors";
import { entries, media, member, organization, user, workspacePlan } from "../db/schema";
import { type BillingInterval, type Currency, PLANS, type PlanId, type PlanLimits } from "../domain/plans";
import { isCloudInstance } from "./auth";
import { type Database, Db } from "./db";
import { instanceUrl } from "./instance";
import { mediaEgressCount, requestCount } from "./request-limits";
import { mediaLimits } from "./storage";

/**
 * Billing runs on the cloud instance once Polar is configured (IS_CLOUD_INSTANCE=true and POLAR_ACCESS_TOKEN
 * set). Otherwise there are no plans, no Polar calls and no limits beyond the instance's own config.
 */
export const billingEnabled = (env: Env) => isCloudInstance(env) && Boolean(env.POLAR_ACCESS_TOKEN?.trim());

/** Custom domains a workspace may have when no plan applies (self-hosted, or the instance admin's own). */
export const UNPLANNED_CUSTOM_DOMAINS = 1;

/** Polar statuses that keep Pro: past_due too, while Polar retries the payment. */
const ENTITLED = new Set(["active", "trialing", "past_due"]);
/** A missed renewal webhook doesn't downgrade anyone right at period end. */
export const GRACE_MS = 3 * 24 * 60 * 60_000;

export interface Subscription {
  readonly interval: BillingInterval | null;
  readonly status: string;
  readonly currentPeriodEnd: string | null;
  readonly cancelAtPeriodEnd: boolean;
}

export interface Entitlement {
  /** Whether plans apply to this workspace: false when self-hosted, billing isn't configured, or it's exempt. */
  readonly billed: boolean;
  /** The instance admin's own workspace on the cloud instance: no plan limits. */
  readonly exempt: boolean;
  readonly plan: PlanId;
  readonly limits: PlanLimits;
  readonly subscription: Subscription | null;
  /** Polar's customer id once the workspace has bought, for the customer portal. */
  readonly customerId: string | null;
}

type PlanRow = {
  readonly plan: string | null;
  readonly interval: string | null;
  readonly status: string | null;
  readonly currentPeriodEnd: Date | null;
  readonly cancelAtPeriodEnd: boolean | null;
  readonly customerId: string | null;
};

export const isEntitled = (row: PlanRow, now = Date.now()) =>
  row.plan === "pro" &&
  row.status !== null &&
  ENTITLED.has(row.status) &&
  (row.currentPeriodEnd === null || row.currentPeriodEnd.getTime() + GRACE_MS > now);

/** Limits when no plan applies: unlimited entries, the instance's MEDIA_QUOTA_MB, one custom domain, branches. */
const unplanned = (env: Env, atLeastBytes = 0): PlanLimits => ({
  entries: null,
  storageBytes: Math.max(mediaLimits(env).quotaBytes, atLeastBytes),
  customDomains: UNPLANNED_CUSTOM_DOMAINS,
  branches: true,
  requests: null,
  members: null,
  mediaEgress: null,
});

/** EXEMPT_EMAILS: a comma-separated list of accounts whose own workspaces are exempt like the instance admin's. */
export const exemptEmails = (env: Pick<Env, "EXEMPT_EMAILS">) =>
  (env.EXEMPT_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);

/**
 * The one exemption rule every limit uses (gates, request and media limits, the domain cron): the
 * workspace is owned by the instance admin or by an EXEMPT_EMAILS account.
 */
const exemptOwner = (env: Env) => {
  const emails = exemptEmails(env);
  return emails.length === 0
    ? sql`${user.isInstanceAdmin}`
    : sql`(${user.isInstanceAdmin} or lower(${user.email}) in (${sql.join(
        emails.map((email) => sql`${email}`),
        sql`, `,
      )}))`;
};

/** One primary-key read: the plan row and whether an exempt account owns the workspace. */
const readPlan = (env: Env, d: Database, workspaceId: string) =>
  d
    .select({
      plan: workspacePlan.plan,
      interval: workspacePlan.interval,
      status: workspacePlan.status,
      currentPeriodEnd: workspacePlan.currentPeriodEnd,
      cancelAtPeriodEnd: workspacePlan.cancelAtPeriodEnd,
      customerId: workspacePlan.customerId,
      exempt: sql<unknown>`exists (select 1 from ${member} inner join ${user} on ${user.id} = ${member.userId} where ${member.organizationId} = ${organization.id} and ${member.role} = 'owner' and ${exemptOwner(env)})`,
    })
    .from(organization)
    .leftJoin(workspacePlan, eq(workspacePlan.organizationId, organization.id))
    .where(eq(organization.id, workspaceId))
    .limit(1);

/** A workspace's plan and limits, from our database only (never Polar). */
export const entitlementFor = (env: Env, d: Database, workspaceId: string): Promise<Entitlement> => {
  const unbilled: Entitlement = {
    billed: false,
    exempt: false,
    plan: "pro",
    limits: unplanned(env),
    subscription: null,
    customerId: null,
  };
  if (!billingEnabled(env)) return Promise.resolve(unbilled);
  return readPlan(env, d, workspaceId).then(([row]) => {
    const exempt = Boolean(Number(row?.exempt ?? 0));
    const subscription: Subscription | null = row?.plan
      ? {
          interval: (row.interval as BillingInterval | null) ?? null,
          status: row.status ?? "",
          currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
          cancelAtPeriodEnd: row.cancelAtPeriodEnd === true,
        }
      : null;
    if (exempt) {
      return { ...unbilled, exempt: true, limits: unplanned(env, PLANS.pro.storageBytes), subscription };
    }
    const plan: PlanId = row && isEntitled(row) ? "pro" : "free";
    return {
      billed: true,
      exempt: false,
      plan,
      limits: PLANS[plan],
      subscription,
      customerId: row?.customerId ?? null,
    };
  });
};

/** The request's billing view: each workspace's entitlement is read at most once per request. */
export class Billing extends Context.Service<
  Billing,
  {
    readonly enabled: boolean;
    readonly entitlement: (workspaceId: string) => Effect.Effect<Entitlement>;
    /** Entries on main and media bytes, for the usage bars. */
    readonly usage: (workspaceId: string) => Effect.Effect<{
      readonly entries: number;
      readonly storageBytes: number;
      readonly requests: number;
      readonly mediaEgress: number;
    }>;
    /** Whether the user owns the workspace: only owners see and change billing. */
    readonly isOwner: (workspaceId: string, userId: string) => Effect.Effect<boolean>;
    /** A Polar checkout for Pro; Polar creates the customer (external id = workspace id) when it succeeds. */
    readonly checkout: (input: CheckoutInput) => Effect.Effect<{ readonly url: string }>;
    /** A Polar customer portal link for the workspace. */
    readonly portal: (workspaceId: string, customerId: string | null) => Effect.Effect<{ readonly url: string }>;
  }
>()("kladde/Billing") {
  static readonly layer = (env: Env) =>
    Layer.effect(
      Billing,
      Effect.gen(function* () {
        const db = yield* Db;
        const known = new Map<string, Entitlement>();
        const entitlement = (workspaceId: string) => {
          const hit = known.get(workspaceId);
          if (hit) return Effect.succeed(hit);
          return db
            .run((d) => entitlementFor(env, d, workspaceId))
            .pipe(
              Effect.orDie,
              Effect.tap((value) => Effect.sync(() => known.set(workspaceId, value))),
            );
        };
        const logged = (error: unknown) => {
          console.error(error instanceof Error ? error.message : error);
          return error;
        };
        const checkout = (input: CheckoutInput) =>
          Effect.tryPromise({ try: () => createCheckout(env, input), catch: logged }).pipe(
            Effect.orDie,
            Effect.map(({ url }) => ({ url })),
          );
        const portal = (workspaceId: string, customerId: string | null) =>
          Effect.tryPromise({ try: () => createPortalSession(env, { workspaceId, customerId }), catch: logged }).pipe(
            Effect.orDie,
            Effect.map(({ customer_portal_url }) => ({ url: customer_portal_url })),
          );
        const usage = (workspaceId: string) =>
          Effect.all(
            [
              db.run((d) => usageFor(d, workspaceId)).pipe(Effect.orDie),
              Effect.promise(() => requestCount(env, workspaceId).catch(() => 0)),
              Effect.promise(() => mediaEgressCount(env, workspaceId).catch(() => 0)),
            ],
            { concurrency: 3 },
          ).pipe(Effect.map(([counts, requests, mediaEgress]) => ({ ...counts, requests, mediaEgress })));
        const isOwner = (workspaceId: string, userId: string) =>
          db
            .run((d) =>
              d
                .select({ role: member.role })
                .from(member)
                .where(and(eq(member.organizationId, workspaceId), eq(member.userId, userId)))
                .limit(1),
            )
            .pipe(
              Effect.orDie,
              Effect.map(([row]) => row?.role === "owner"),
            );
        return Billing.of({ enabled: billingEnabled(env), entitlement, usage, isOwner, checkout, portal });
      }),
    );
}

const upgrade = "Upgrade to Pro in Settings → Plan & billing.";

/** Entries on main and media bytes, for the usage bars. */
export const usageFor = (d: Database, workspaceId: string) =>
  Promise.all([
    d.select({ total: count() }).from(entries).where(eq(entries.organizationId, workspaceId)),
    d
      .select({ used: sum(media.size) })
      .from(media)
      .where(eq(media.organizationId, workspaceId)),
  ]).then(([[e], [m]]) => ({ entries: Number(e?.total ?? 0), storageBytes: Number(m?.used ?? 0) }));

/** Refuses a new entry once the workspace's plan cap is reached. Counted from our database. */
export const requireEntryRoom = (billing: Billing["Service"], db: Db["Service"], workspaceId: string) =>
  Effect.gen(function* () {
    const { limits, plan } = yield* billing.entitlement(workspaceId);
    if (limits.entries === null) return;
    const [row] = yield* db
      .run((d) => d.select({ total: count() }).from(entries).where(eq(entries.organizationId, workspaceId)))
      .pipe(Effect.orDie);
    if (Number(row?.total ?? 0) < limits.entries) return;
    return yield* new PlanLimit({
      limit: "entries",
      message: `This workspace has reached the ${limits.entries.toLocaleString("en-US")} entries of the ${plan === "free" ? "Free" : "Pro"} plan. Existing entries can still be edited.${plan === "free" ? ` ${upgrade}` : ""}`,
    });
  });

/** Branches and preview tokens are Pro features; existing ones stay readable after a downgrade. */
export const requireBranches = (
  billing: Billing["Service"],
  workspaceId: string,
  limit: "branches" | "preview_tokens",
) =>
  Effect.gen(function* () {
    const { limits } = yield* billing.entitlement(workspaceId);
    if (limits.branches) return;
    return yield* new PlanLimit({
      limit,
      message: `${limit === "branches" ? "New branches" : "Preview tokens"} are part of the Pro plan. Existing branches and change requests stay readable. ${upgrade}`,
    });
  });

export const planLimitMessage = {
  storage: (left: string, total: string) =>
    `This workspace has ${left} of the ${total} storage on the Free plan left. Delete files to make room, or upgrade to Pro in Settings → Plan & billing.`,
  customDomains: `Custom domains are part of the Pro plan. ${upgrade}`,
};

// ---------------------------------------------------------------------------------------------------------
// Polar: checkout, customer portal, webhooks. Called only from the billing routes, never on the hot path.

const POLAR_VERSION = "2027-01";

const polarBase = (env: Env) =>
  env.POLAR_SERVER === "sandbox" ? "https://sandbox-api.polar.sh" : "https://api.polar.sh";

export class PolarError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    // Polar's validation errors echo the input; keep email addresses out of the logs.
    super(`Polar answered ${status}: ${detail.replace(/[^\s"'<>@]+@[^\s"'<>@]+/g, "[email]").slice(0, 500)}`);
  }
}

const polarPost = async <T>(env: Env, path: string, body: unknown): Promise<T> => {
  const response = await fetch(`${polarBase(env)}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.POLAR_ACCESS_TOKEN ?? ""}`,
      "content-type": "application/json",
      "polar-version": POLAR_VERSION,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new PolarError(response.status, await response.text());
  return (await response.json()) as T;
};

/**
 * Ends a subscription right away (Polar's revoke), for a workspace that is being deleted. Already
 * ended or unknown subscriptions count as done, so a retried deletion doesn't fail on them.
 * Needs `subscriptions:write` on POLAR_ACCESS_TOKEN.
 */
export const revokeSubscription = async (env: Env, subscriptionId: string) => {
  const response = await fetch(`${polarBase(env)}/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${env.POLAR_ACCESS_TOKEN ?? ""}`, "polar-version": POLAR_VERSION },
  });
  if (response.ok || response.status === 404) return;
  const detail = await response.text();
  if (response.status === 403 && /AlreadyCanceled/i.test(detail)) return;
  throw new PolarError(response.status, detail);
};

/** The Pro products, monthly and yearly; both are offered at checkout with the chosen one first. */
export const proProducts = (env: Env) => ({
  month: env.POLAR_PRODUCT_PRO_MONTHLY ?? "",
  year: env.POLAR_PRODUCT_PRO_YEARLY ?? "",
});

export interface CheckoutInput {
  readonly workspaceId: string;
  readonly interval: BillingInterval;
  readonly currency: Currency;
  readonly email: string;
  readonly ip: string | null;
}

/**
 * The prefilled email is a convenience: when Polar rejects the session (422, e.g. an address it won't
 * accept), the checkout is created again without it and the buyer types one in.
 */
export const createCheckout = async (env: Env, input: CheckoutInput) => {
  const products = proProducts(env);
  const app = new URL(instanceUrl(env)).origin;
  const other: BillingInterval = input.interval === "month" ? "year" : "month";
  const session = {
    products: [products[input.interval], products[other]],
    currency: input.currency,
    external_customer_id: input.workspaceId,
    ...(input.ip ? { customer_ip_address: input.ip } : {}),
    metadata: { workspace_id: input.workspaceId },
    success_url: `${app}/settings?tab=billing&checkout=success`,
    return_url: `${app}/settings?tab=billing`,
  };
  try {
    return await polarPost<{ url: string }>(env, "/v1/checkouts/", { ...session, customer_email: input.email });
  } catch (error) {
    if (!(error instanceof PolarError) || error.status !== 422) throw error;
    console.warn(`${error.message}; retrying the checkout without the prefilled email`);
    return polarPost<{ url: string }>(env, "/v1/checkouts/", session);
  }
};

/** A one-hour customer portal link: invoices, payment method, plan switch and cancel. */
export const createPortalSession = (
  env: Env,
  input: { readonly workspaceId: string; readonly customerId: string | null },
) =>
  polarPost<{ customer_portal_url: string }>(env, "/v1/customer-sessions/", {
    ...(input.customerId ? { customer_id: input.customerId } : { external_customer_id: input.workspaceId }),
    return_url: `${new URL(instanceUrl(env)).origin}/settings?tab=billing`,
  });

const decodeBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
const encodeBase64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

const sameString = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

/** Standard Webhooks: v1 HMAC-SHA256 of "{id}.{timestamp}.{body}", keyed by the whsec_ secret, within 5 minutes. */
export const verifyWebhook = async (secret: string, headers: Headers, body: string, now = Date.now()) => {
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  if (!secret || !id || !timestamp || !signatures) return false;
  const seconds = Number(timestamp);
  if (!Number.isInteger(seconds) || Math.abs(now / 1000 - seconds) > 300) return false;
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = decodeBase64(secret.replace(/^whsec_/, ""));
  } catch {
    return false;
  }
  const hmac = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = encodeBase64(
    await crypto.subtle.sign("HMAC", hmac, new TextEncoder().encode(`${id}.${timestamp}.${body}`)),
  );
  return signatures.split(" ").some((entry) => {
    const [version, signature] = entry.split(",");
    return version === "v1" && signature !== undefined && sameString(signature, expected);
  });
};

/** The part of Polar's Subscription object the sync reads. */
export interface PolarSubscription {
  readonly id: string;
  readonly status: string;
  readonly recurring_interval?: string | null;
  readonly current_period_end?: string | null;
  readonly cancel_at_period_end?: boolean | null;
  readonly modified_at?: string | null;
  readonly created_at?: string | null;
  readonly product_id?: string | null;
  readonly customer_id?: string | null;
  readonly metadata?: Record<string, unknown> | null;
  readonly customer?: { readonly external_id?: string | null } | null;
}

export type SyncResult = "updated" | "stale" | "ignored";

/**
 * Writes a subscription event into workspace_plan. Replays and out-of-order deliveries are harmless:
 * an event older than the row (by the subscription's modified_at) is dropped, and a lapsed second
 * subscription can't downgrade a workspace whose current one is active.
 */
export const syncSubscription = async (env: Env, d: Database, sub: PolarSubscription): Promise<SyncResult> => {
  const fromMetadata = sub.metadata?.workspace_id;
  const workspaceId = typeof fromMetadata === "string" ? fromMetadata : (sub.customer?.external_id ?? null);
  const products = proProducts(env);
  if (!workspaceId || !sub.product_id || (sub.product_id !== products.month && sub.product_id !== products.year)) {
    return "ignored";
  }
  const [workspace] = await d
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, workspaceId))
    .limit(1);
  if (!workspace) return "ignored";

  const syncedAt = new Date(sub.modified_at ?? sub.created_at ?? Date.now());
  const values = {
    plan: "pro" as const,
    interval: sub.recurring_interval === "year" ? ("year" as const) : ("month" as const),
    status: sub.status,
    subscriptionId: sub.id,
    customerId: sub.customer_id ?? null,
    currentPeriodEnd: sub.current_period_end ? new Date(sub.current_period_end) : null,
    cancelAtPeriodEnd: sub.cancel_at_period_end === true,
    syncedAt,
  };

  const [current] = await d.select().from(workspacePlan).where(eq(workspacePlan.organizationId, workspaceId)).limit(1);
  if (current) {
    if (current.subscriptionId === sub.id && current.syncedAt.getTime() > syncedAt.getTime()) return "stale";
    if (current.subscriptionId !== sub.id && isEntitled(current) && !isEntitled(values)) return "stale";
  }
  await d
    .insert(workspacePlan)
    .values({ organizationId: workspaceId, ...values })
    .onConflictDoUpdate({ target: workspacePlan.organizationId, set: values });
  return "updated";
};
