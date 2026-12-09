import { env, runInDurableObject } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app as api } from "../src/api/app";
import { customHostApi } from "../src/api/custom-host";
import {
  flushRequestCounts,
  monthOf,
  nextMonthStart,
  requestCount,
  requestLimit,
  resetRequestLimitCache,
} from "../src/services/request-limits";
import { onPostgres, raw } from "./db";
import { client, json, lastMailTo, sessionCookie } from "./helpers";

const limitsEnv: Env = {
  ...env,
  DB: env.REQUEST_DB,
  IS_CLOUD_INSTANCE: "true",
  CF_SAAS_TOKEN: "cf-test",
  CF_ZONE_ID: "zone-test",
  CUSTOM_DOMAIN_TARGET: "customers.kladdecms.com",
  POLAR_ACCESS_TOKEN: "polar_oat_test",
  POLAR_PRODUCT_PRO_MONTHLY: "prod-month",
  POLAR_PRODUCT_PRO_YEARLY: "prod-year",
};
const db = raw(env.REQUEST_DB);

type Client = ReturnType<typeof client>;
const signUp = async (as: Client, email: string) => {
  await as.request("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password: "correct-horse-battery", name: email.split("@")[0] },
  });
  const { pathname, search } = new URL(lastMailTo(email).link);
  as.setCookie(sessionCookie(await as.request(`${pathname}${search}`, { auth: false })));
  return json(await as.request("/api/v1/me"));
};

/** Sets a workspace's count for a month straight in its Durable Object. */
const setCount = (workspaceId: string, count: number, month = monthOf(Date.now())) =>
  runInDurableObject(env.REQUEST_COUNTER.get(env.REQUEST_COUNTER.idFromName(workspaceId)), (_, state) =>
    state.storage.put(`m:${month}`, count),
  );

const read = (slug: string, path = "/entries", testEnv = limitsEnv) =>
  api.request(`/api/v1/w/${slug}${path}`, {}, testEnv);

const ada = client(limitsEnv);
let slug = "";
let workspaceId = "";

beforeAll(async () => {
  const me = await signUp(ada, "ada@example.com");
  slug = me.workspaces[0].slug;
  workspaceId = me.workspaces[0].id;
});
beforeEach(() => resetRequestLimitCache());

describe("monthly request limits", () => {
  it("counts every public content API request, misses and repeats included, and nothing else", async () => {
    await setCount(workspaceId, 0);
    expect((await read(slug)).status).toBe(200);
    expect((await read(slug)).status).toBe(200);
    expect((await read(slug, "/entries/missing")).status).toBe(404);
    await ada.request("/api/v1/admin/collections");
    await flushRequestCounts();
    expect(await requestCount(limitsEnv, workspaceId)).toBe(3);
    const billing = await json(await ada.request("/api/v1/admin/billing"));
    expect(billing).toMatchObject({ limits: { requests: 5000 }, usage: { requests: 3 } });
  });

  it("counts requests on the workspace's custom domain too", async () => {
    await setCount(workspaceId, 10);
    await db
      .prepare(
        "insert into custom_domains (id, organization_id, hostname, cloudflare_id, status, records, errors) values (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind("dom-req", workspaceId, "cms.example.org", "cf-req", "active", "[]", "[]")
      .run();
    const response = await customHostApi.request("https://cms.example.org/entries", {}, limitsEnv);
    expect(response.status).toBe(200);
    await flushRequestCounts();
    expect(await requestCount(limitsEnv, workspaceId)).toBe(11);
  });

  it("answers 429 request_limit_exceeded with Retry-After once Free's 5,000 are used", async () => {
    await setCount(workspaceId, 4999);
    expect((await read(slug)).status).toBe(200);
    await flushRequestCounts();
    const over = await read(slug);
    expect(over.status).toBe(429);
    expect(over.headers.get("cache-control")).toBe("no-store");
    expect(over.headers.get("access-control-allow-origin")).toBe("*");
    const retryAfter = Number(over.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(Math.ceil((nextMonthStart(Date.now()) - Date.now()) / 1000) + 1);
    const body = await json(over);
    expect(body.error.code).toBe("request_limit_exceeded");
    expect(body.error.message).toContain("5,000 API requests");
    expect(body.error.message).toContain("Upgrade to Pro");
    // Refused requests aren't counted, and the admin keeps working.
    await flushRequestCounts();
    expect(await requestCount(limitsEnv, workspaceId)).toBe(5000);
    expect((await ada.request("/api/v1/admin/collections")).status).toBe(200);
  });

  it("starts over on the 1st of the month (UTC)", async () => {
    const now = Date.now();
    const next = nextMonthStart(now) + 1000;
    await setCount(workspaceId, 6000);
    expect(requestLimit(limitsEnv, workspaceId, now)).toBeUndefined();
    await flushRequestCounts();
    expect(requestLimit(limitsEnv, workspaceId, now)?.status).toBe(429);
    expect(requestLimit(limitsEnv, workspaceId, next)).toBeUndefined();
    await flushRequestCounts();
    expect(await requestCount(limitsEnv, workspaceId, next)).toBe(1);
    expect(monthOf(Date.UTC(2026, 11, 31, 23, 59, 59))).toBe("2026-12");
    expect(monthOf(Date.UTC(2027, 0, 1, 0, 0, 0))).toBe("2027-01");
    expect(nextMonthStart(Date.UTC(2026, 11, 15))).toBe(Date.UTC(2027, 0, 1));
  });

  it("gives Pro 500,000", async () => {
    await db
      .prepare(
        "insert into workspace_plan (organization_id, plan, interval, status, current_period_end, cancel_at_period_end, synced_at) values (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        workspaceId,
        "pro",
        "month",
        "active",
        onPostgres ? new Date(Date.now() + 30 * 86_400_000).toISOString() : Date.now() + 30 * 86_400_000,
        onPostgres ? false : 0,
        onPostgres ? new Date().toISOString() : Date.now(),
      )
      .run();
    await setCount(workspaceId, 6000);
    expect((await read(slug)).status).toBe(200);
    await flushRequestCounts();
    expect((await read(slug)).status).toBe(200);
    await setCount(workspaceId, 499_999);
    expect((await read(slug)).status).toBe(200);
    await flushRequestCounts();
    const over = await read(slug);
    expect(over.status).toBe(429);
    expect((await json(over)).error.message).not.toContain("Upgrade");
  });

  it("never limits the instance admin's own workspaces", async () => {
    const owner = client(limitsEnv);
    const me = await signUp(owner, "admin@example.com");
    const adminSlug = me.workspaces[0].slug;
    await setCount(me.workspaces[0].id, 1_000_000);
    expect((await read(adminSlug)).status).toBe(200);
    await flushRequestCounts();
    expect((await read(adminSlug)).status).toBe(200);
  });

  it("does nothing on a self-hosted instance", async () => {
    const selfHosted: Env = { ...limitsEnv, IS_CLOUD_INSTANCE: "false" };
    await setCount(workspaceId, 1_000_000);
    expect(requestLimit(selfHosted, workspaceId)).toBeUndefined();
    await flushRequestCounts();
    expect(await requestCount(selfHosted, workspaceId)).toBe(0);
  });
});
