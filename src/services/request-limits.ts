import { DurableObject, waitUntil } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { organization } from "../db/schema";
import { formatBytes } from "../domain/media";
import { billingEnabled, entitlementFor } from "./billing";
import { databaseFor } from "./db";
import { currentRequest, withDatabaseScope } from "./request-context";

/** The calendar month in UTC a request counts towards: "2026-12". */
export const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7);

/** The first instant of the next UTC month, when counts reset. */
export const nextMonthStart = (now: number) => {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
};

/**
 * One counter per workspace and calendar month (UTC): public content API requests ("m:<month>") and
 * bytes served from /media ("b:<month>"). Durable Object storage calls in one request run without
 * interleaving, so get + put is an atomic increment.
 */
export class RequestCounter extends DurableObject<Env> {
  private async add(prefix: "m" | "b", month: string, amount: number): Promise<number> {
    const key = `${prefix}:${month}`;
    const current = await this.ctx.storage.get<number>(key);
    if (current === undefined) {
      const cutoff = monthOf(Date.now() - 40 * 86_400_000);
      const old = await this.ctx.storage.list({ prefix: `${prefix}:` });
      await this.ctx.storage.delete([...old.keys()].filter((name) => name.slice(2) < cutoff));
    }
    const next = (current ?? 0) + amount;
    await this.ctx.storage.put(key, next);
    return next;
  }

  hit(month: string): Promise<number> {
    return this.add("m", month, 1);
  }

  addBytes(month: string, bytes: number): Promise<number> {
    return this.add("b", month, bytes);
  }

  async count(month: string): Promise<number> {
    return (await this.ctx.storage.get<number>(`m:${month}`)) ?? 0;
  }

  async bytes(month: string): Promise<number> {
    return (await this.ctx.storage.get<number>(`b:${month}`)) ?? 0;
  }

  /** Forgets every count: the workspace was deleted. */
  async wipe(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/** Billing is on and the instance binds the counter (self-host templates may leave it out). */
const counting = (env: Env) => billingEnabled(env) && Boolean(env.REQUEST_COUNTER);
const counter = (env: Env, workspaceId: string) => {
  const namespace = env.REQUEST_COUNTER as NonNullable<Env["REQUEST_COUNTER"]>;
  return namespace.get(namespace.idFromName(workspaceId));
};

/** This month's public API requests for a workspace (for the usage bar). */
export const requestCount = (env: Env, workspaceId: string, now = Date.now()) =>
  counting(env) ? counter(env, workspaceId).count(monthOf(now)) : Promise.resolve(0);

/** This month's bytes served from /media for a workspace (for the usage bar). */
export const mediaEgressCount = (env: Env, workspaceId: string, now = Date.now()) =>
  counting(env) ? counter(env, workspaceId).bytes(monthOf(now)) : Promise.resolve(0);

type Meter = "requests" | "mediaEgress";
interface Over {
  readonly month: string;
  readonly until: number;
  readonly limit: number;
  readonly free: boolean;
}

const TTL_MS = 60_000;
/** Workspaces this isolate knows are over a limit, until a re-check. Read on the hot path: memory only. */
const over: Record<Meter, Map<string, Over>> = { requests: new Map(), mediaEgress: new Map() };
/** Each workspace's limits, cached per isolate so counting reads the database at most once a minute. */
const limits = new Map<
  string,
  {
    readonly requests: number | null;
    readonly mediaEgress: number | null;
    readonly free: boolean;
    readonly until: number;
  }
>();
/** Workspace ids by slug, learned off the hot path, for media cache hits that only know the slug. */
const slugs = new Map<string, string>();
/** Counting still running after the response; tests await it. */
const pending = new Set<Promise<unknown>>();

export const flushRequestCounts = async () => {
  while (pending.size > 0) await Promise.all([...pending]);
};

/** Forgets what this isolate learned (tests that change a plan or the clock). */
export const resetRequestLimitCache = () => {
  over.requests.clear();
  over.mediaEgress.clear();
  limits.clear();
};

const limitsFor = async (env: Env, workspaceId: string, now: number) => {
  const known = limits.get(workspaceId);
  if (known && known.until > now) return known;
  const entitlement = await entitlementFor(env, databaseFor(env), workspaceId);
  const value = {
    requests: entitlement.billed ? entitlement.limits.requests : null,
    mediaEgress: entitlement.billed ? entitlement.limits.mediaEgress : null,
    free: entitlement.plan === "free",
    until: now + TTL_MS,
  };
  limits.set(workspaceId, value);
  return value;
};

/**
 * Runs counting after the response. The request's own database clients are closed as soon as it is
 * answered, so the work gets a database scope of its own, closed when it is done.
 */
const later = (env: Env, work: () => Promise<unknown>) => {
  const running = withDatabaseScope(env, work)
    .catch((error) => console.error("Usage count failed", error))
    .finally(() => pending.delete(running));
  pending.add(running);
  try {
    waitUntil(running);
  } catch {
    // Outside a request (tests calling the app directly) the promise simply runs on.
  }
};

const note = (
  meter: Meter,
  workspaceId: string,
  month: string,
  now: number,
  total: number,
  limit: number | null,
  free: boolean,
) => {
  if (limit !== null && total >= limit) over[meter].set(workspaceId, { month, until: now + TTL_MS, limit, free });
  else over[meter].delete(workspaceId);
};

const knownOver = (meter: Meter, workspaceId: string, now: number) => {
  const known = over[meter].get(workspaceId);
  return known && known.month === monthOf(now) && known.until > now ? known : undefined;
};

const resetDay = (time: number) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(time));

const tooMany = (code: string, message: string, now: number) => {
  const requestId = currentRequest()?.id;
  return Response.json(
    { error: { code, message, ...(requestId ? { requestId } : {}) } },
    {
      status: 429,
      headers: {
        "Retry-After": String(Math.max(1, Math.ceil((nextMonthStart(now) - now) / 1000))),
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
};

/**
 * Counts a public content API request (the /api/v1/w/:workspace routes and custom-domain hosts, cached or
 * not) and answers 429 once the workspace is over its monthly limit. The hot path only reads memory: the
 * count and the plan are updated after the response, so an isolate learns a workspace is over the limit
 * from its own next count, and re-checks a minute later.
 */
export const requestLimit = (env: Env, workspaceId: string, now = Date.now()): Response | undefined => {
  if (!counting(env)) return undefined;
  const known = knownOver("requests", workspaceId, now);
  if (known) {
    return tooMany(
      "request_limit_exceeded",
      `This workspace has used its ${known.limit.toLocaleString("en-US")} API requests for this month. They reset on ${resetDay(nextMonthStart(now))}.${known.free ? " Upgrade to Pro in Settings → Plan & billing for 500,000 a month." : ""}`,
      now,
    );
  }
  const month = monthOf(now);
  later(env, () =>
    Promise.all([counter(env, workspaceId).hit(month), limitsFor(env, workspaceId, now)]).then(([total, plan]) =>
      note("requests", workspaceId, month, now, total, plan.requests, plan.free),
    ),
  );
  return undefined;
};

/** Who a /media request belongs to: the custom domain's workspace, or the slug in the app-host path. */
export type MediaOwner = { readonly id: string } | { readonly slug: string };

const idOf = (owner: MediaOwner) => ("id" in owner ? owner.id : slugs.get(owner.slug));

/** 429 media_egress_exceeded when this isolate knows the workspace has used its monthly media bandwidth. */
export const mediaEgressLimit = (env: Env, owner: MediaOwner, now = Date.now()): Response | undefined => {
  if (!counting(env)) return undefined;
  const id = idOf(owner);
  const known = id ? knownOver("mediaEgress", id, now) : undefined;
  if (!known) return undefined;
  return tooMany(
    "media_egress_exceeded",
    `This workspace has used its ${formatBytes(known.limit)} of media bandwidth for this month. It resets on ${resetDay(nextMonthStart(now))}.${known.free ? " Upgrade to Pro in Settings → Plan & billing for 250 GB a month." : ""}`,
    now,
  );
};

/** Bytes a /media response sends: the body of a 200 or 206 (the range), nothing for 304 and errors. */
export const bytesSent = (response: Response) => {
  if (response.status !== 200 && response.status !== 206) return 0;
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > 0) return length;
  const range = /bytes (\d+)-(\d+)\//.exec(response.headers.get("content-range") ?? "");
  return range ? Number(range[2]) - Number(range[1]) + 1 : 0;
};

/** Adds a /media response's bytes to the workspace's month, after the response. */
export const recordMediaEgress = (env: Env, owner: MediaOwner, bytes: number, now = Date.now()) => {
  if (!counting(env) || bytes <= 0) return;
  const month = monthOf(now);
  later(env, async () => {
    let id = idOf(owner);
    if (!id && "slug" in owner) {
      const [row] = await databaseFor(env)
        .select({ id: organization.id })
        .from(organization)
        .where(eq(organization.slug, owner.slug))
        .limit(1);
      if (!row) return;
      id = row.id;
      slugs.set(owner.slug, id);
    }
    if (!id) return;
    const workspaceId = id;
    const [total, plan] = await Promise.all([
      counter(env, workspaceId).addBytes(month, bytes),
      limitsFor(env, workspaceId, now),
    ]);
    note("mediaEgress", workspaceId, month, now, total, plan.mediaEgress, plan.free);
  });
};
