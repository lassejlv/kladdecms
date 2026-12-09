import { DurableObject, waitUntil } from "cloudflare:workers";
import { billingEnabled, entitlementFor } from "./billing";
import { databaseFor } from "./db";
import { currentRequest } from "./request-context";

/** The calendar month in UTC a request counts towards: "2026-12". */
export const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7);

/** The first instant of the next UTC month, when counts reset. */
export const nextMonthStart = (now: number) => {
  const date = new Date(now);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
};

/**
 * One counter per workspace: public content API requests per calendar month (UTC). Durable Object
 * storage calls in one request run without interleaving, so get + put is an atomic increment.
 */
export class RequestCounter extends DurableObject<Env> {
  async hit(month: string): Promise<number> {
    const key = `m:${month}`;
    const current = await this.ctx.storage.get<number>(key);
    if (current === undefined) {
      const old = await this.ctx.storage.list({ prefix: "m:" });
      await this.ctx.storage.delete(
        [...old.keys()].filter((name) => name < `m:${monthOf(Date.now() - 40 * 86_400_000)}`),
      );
    }
    const next = (current ?? 0) + 1;
    await this.ctx.storage.put(key, next);
    return next;
  }

  async count(month: string): Promise<number> {
    return (await this.ctx.storage.get<number>(`m:${month}`)) ?? 0;
  }
}

const counter = (namespace: NonNullable<Env["REQUEST_COUNTER"]>, workspaceId: string) =>
  namespace.get(namespace.idFromName(workspaceId));

/** This month's public API requests for a workspace (for the usage bar). */
export const requestCount = (env: Env, workspaceId: string, now = Date.now()) =>
  billingEnabled(env) && env.REQUEST_COUNTER
    ? counter(env.REQUEST_COUNTER, workspaceId).count(monthOf(now))
    : Promise.resolve(0);

const TTL_MS = 60_000;
/** Workspaces this isolate knows are over their limit, until a re-check. Read on the hot path: memory only. */
const over = new Map<
  string,
  { readonly month: string; readonly until: number; readonly limit: number; readonly free: boolean }
>();
/** Each workspace's request limit, cached per isolate so counting reads the database at most once a minute. */
const limits = new Map<string, { readonly limit: number | null; readonly free: boolean; readonly until: number }>();
/** Counting still running after the response; tests await it. */
const pending = new Set<Promise<unknown>>();

export const flushRequestCounts = async () => {
  while (pending.size > 0) await Promise.all([...pending]);
};

/** Forgets what this isolate learned (tests that change a plan or the clock). */
export const resetRequestLimitCache = () => {
  over.clear();
  limits.clear();
};

const limitFor = async (env: Env, workspaceId: string, now: number) => {
  const known = limits.get(workspaceId);
  if (known && known.until > now) return known;
  const entitlement = await entitlementFor(env, databaseFor(env), workspaceId);
  const value = {
    limit: entitlement.billed ? entitlement.limits.requests : null,
    free: entitlement.plan === "free",
    until: now + TTL_MS,
  };
  limits.set(workspaceId, value);
  return value;
};

const record = async (
  env: Env,
  namespace: NonNullable<Env["REQUEST_COUNTER"]>,
  workspaceId: string,
  month: string,
  now: number,
) => {
  const [count, { limit, free }] = await Promise.all([
    counter(namespace, workspaceId).hit(month),
    limitFor(env, workspaceId, now),
  ]);
  if (limit !== null && count >= limit) over.set(workspaceId, { month, until: now + TTL_MS, limit, free });
  else over.delete(workspaceId);
};

const monthName = (time: number) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(time));

/**
 * Counts a public content API request (the /api/v1/w/:workspace routes and custom-domain hosts, cached or
 * not) and answers 429 once the workspace is over its monthly limit. The hot path only reads memory: the
 * count and the plan are updated after the response, so an isolate learns a workspace is over the limit
 * from its own next count, and re-checks a minute later.
 */
export const requestLimit = (env: Env, workspaceId: string, now = Date.now()): Response | undefined => {
  const namespace = env.REQUEST_COUNTER;
  if (!billingEnabled(env) || !namespace) return undefined;
  const month = monthOf(now);
  const known = over.get(workspaceId);
  if (known && known.month === month && known.until > now) {
    const reset = nextMonthStart(now);
    const requestId = currentRequest()?.id;
    const message = `This workspace has used its ${known.limit.toLocaleString("en-US")} API requests for this month. They reset on ${monthName(reset)}.${known.free ? " Upgrade to Pro in Settings → Plan & billing for 500,000 a month." : ""}`;
    return Response.json(
      { error: { code: "request_limit_exceeded", message, ...(requestId ? { requestId } : {}) } },
      {
        status: 429,
        headers: { "Retry-After": String(Math.max(1, Math.ceil((reset - now) / 1000))), "Cache-Control": "no-store" },
      },
    );
  }
  const counting = record(env, namespace, workspaceId, month, now)
    .catch((error) => console.error("Request count failed", error))
    .finally(() => pending.delete(counting));
  pending.add(counting);
  try {
    waitUntil(counting);
  } catch {
    // Outside a request (tests calling the app directly) the promise simply runs on.
  }
  return undefined;
};
