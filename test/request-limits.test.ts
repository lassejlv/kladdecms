import { env, runInDurableObject } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app as api } from "../src/api/app";
import { customHostApi } from "../src/api/custom-host";
import { withRequestContext } from "../src/services/request-context";
import {
  flushRequestCounts,
  mediaEgressCount,
  mediaEgressLimit,
  monthOf,
  nextMonthStart,
  requestCount,
  requestLimit,
  resetRequestLimitCache,
} from "../src/services/request-limits";
import { edgeCache } from "../src/services/storage";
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

/** Sets a workspace's count for a month straight in its Durable Object ("m" requests, "b" media bytes). */
const setCount = (workspaceId: string, count: number, month = monthOf(Date.now()), prefix: "m" | "b" = "m") =>
  runInDurableObject(env.REQUEST_COUNTER.get(env.REQUEST_COUNTER.idFromName(workspaceId)), (_, state) =>
    state.storage.put(`${prefix}:${month}`, count),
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

  it("still enforces the limit when counting finishes after the request has closed its database", async () => {
    // Through the Worker's request scope, whose database clients close as soon as the response is ready.
    const viaWorker = (path: string) =>
      withRequestContext(new Request(`http://localhost:5173${path}`), limitsEnv, () =>
        api.fetch(new Request(`http://localhost:5173${path}`), limitsEnv),
      );
    await setCount(workspaceId, 4999);
    expect((await viaWorker(`/api/v1/w/${slug}/entries`)).status).toBe(200);
    await flushRequestCounts();
    expect((await viaWorker(`/api/v1/w/${slug}/entries`)).status).toBe(429);
    resetRequestLimitCache();
    await setCount(workspaceId, 0);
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

describe("monthly media bandwidth", () => {
  const GB = 1024 ** 3;
  let url = "";
  let size = 0;
  const media = (path: string, headers: Record<string, string> = {}) => api.request(path, { headers }, limitsEnv);

  beforeAll(async () => {
    await db.prepare("delete from workspace_plan where organization_id = ?").bind(workspaceId).run();
    const text = "kladde media bandwidth test, counted byte by byte.";
    const response = await api.request(
      "/api/v1/admin/media?filename=bandwidth.txt",
      {
        method: "POST",
        headers: {
          origin: "http://localhost:5173",
          cookie: ada.cookie,
          "content-type": "text/plain",
          "content-length": String(text.length),
        },
        body: text,
      },
      limitsEnv,
    );
    expect(response.status).toBe(201);
    const item = await json(response);
    // The workspace has a custom domain by now, so build the app-host form of the file's URL.
    url = `/media/${slug}/${item.id}/${new URL(item.url).pathname.split("/").pop()}`;
    size = text.length;
  });

  it("counts the bytes sent: whole files, ranges, nothing for 304, and edge cache hits", async () => {
    await setCount(workspaceId, 0, monthOf(Date.now()), "b");
    const requestsBefore = await requestCount(limitsEnv, workspaceId);
    const first = await media(url);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag") ?? "";
    await first.arrayBuffer();
    await flushRequestCounts();
    expect(await mediaEgressCount(limitsEnv, workspaceId)).toBe(size);

    const ranged = await media(url, { range: "bytes=0-9" });
    expect(ranged.status).toBe(206);
    await ranged.arrayBuffer();
    await flushRequestCounts();
    expect(await mediaEgressCount(limitsEnv, workspaceId)).toBe(size + 10);

    const unchanged = await media(url, { "if-none-match": etag });
    expect(unchanged.status).toBe(304);
    await flushRequestCounts();
    expect(await mediaEgressCount(limitsEnv, workspaceId)).toBe(size + 10);

    const key = new Request(`http://localhost${url}`);
    for (let attempt = 0; attempt < 50 && !(await edgeCache().match(key)); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await edgeCache().match(key)).toBeDefined();
    const cached = await media(url);
    expect(cached.status).toBe(200);
    await cached.arrayBuffer();
    await flushRequestCounts();
    expect(await mediaEgressCount(limitsEnv, workspaceId)).toBe(2 * size + 10);
    // Media doesn't count as API requests.
    expect(await requestCount(limitsEnv, workspaceId)).toBe(requestsBefore);
    const billing = await json(await ada.request("/api/v1/admin/billing"));
    expect(billing).toMatchObject({ limits: { mediaEgress: 5 * GB }, usage: { mediaEgress: 2 * size + 10 } });
  });

  it("answers 429 media_egress_exceeded once Free's 5 GB are used, until the 1st", async () => {
    await setCount(workspaceId, 5 * GB - 5, monthOf(Date.now()), "b");
    const last = await media(url);
    expect(last.status).toBe(200);
    await last.arrayBuffer();
    await flushRequestCounts();
    const over = await media(url);
    expect(over.status).toBe(429);
    expect(over.headers.get("cache-control")).toBe("no-store");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = await json(over);
    expect(body.error.code).toBe("media_egress_exceeded");
    expect(body.error.message).toMatch(/5\sGB of media bandwidth/);
    expect(body.error.message).toContain("Upgrade to Pro");
    // The public API keeps working; the next month starts over.
    expect((await read(slug)).status).toBe(200);
    const next = nextMonthStart(Date.now()) + 1000;
    expect(mediaEgressLimit(limitsEnv, { id: workspaceId }, next)).toBeUndefined();
  });

  it("never limits the instance admin or a self-hosted instance", async () => {
    const selfHosted: Env = { ...limitsEnv, IS_CLOUD_INSTANCE: "false" };
    expect(mediaEgressLimit(selfHosted, { id: workspaceId })).toBeUndefined();
    expect(await mediaEgressCount(selfHosted, workspaceId)).toBe(0);
    const owner = client(limitsEnv);
    const me = await json(await owner.request("/api/v1/me"));
    expect(me).toBeDefined();
    const admins = await db
      .prepare(
        'select m.organization_id as id from member m join "user" u on u.id = m.user_id where u.is_instance_admin = ?',
      )
      .bind(onPostgres ? true : 1)
      .all<{ id: string }>();
    const adminWorkspace = admins.results[0]?.id ?? "";
    expect(adminWorkspace).not.toBe("");
    await setCount(adminWorkspace, 10_000 * GB, monthOf(Date.now()), "b");
    resetRequestLimitCache();
    expect(mediaEgressLimit(limitsEnv, { id: adminWorkspace })).toBeUndefined();
  });
});
