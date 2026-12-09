import { env } from "cloudflare:test";
import { Effect, Layer } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app as api } from "../src/api/app";
import { PlanLimit } from "../src/api/errors";
import { toolError } from "../src/mcp/server";
import { createCheckout, entitlementFor, exemptEmails, verifyWebhook } from "../src/services/billing";
import { detachLapsed } from "../src/services/custom-domains";
import { Db } from "../src/services/db";
import { Hostnames } from "../src/services/hostnames";
import { onPostgres, raw } from "./db";
import { client, json, lastMailTo, origin, sessionCookie } from "./helpers";

const secretBytes = crypto.getRandomValues(new Uint8Array(24));
const secret = `whsec_${btoa(String.fromCharCode(...secretBytes))}`;
const polar = {
  POLAR_ACCESS_TOKEN: "polar_oat_test",
  POLAR_WEBHOOK_SECRET: secret,
  POLAR_PRODUCT_PRO_MONTHLY: "prod-month",
  POLAR_PRODUCT_PRO_YEARLY: "prod-year",
};
const billingEnv: Env = {
  ...env,
  DB: env.BILLING_DB,
  IS_CLOUD_INSTANCE: "true",
  CF_SAAS_TOKEN: "cf-test",
  CF_ZONE_ID: "zone-test",
  CUSTOM_DOMAIN_TARGET: "customers.kladdecms.com",
  ...polar,
};
/** Self-hosted, even with Polar settings present: no billing, no Polar calls. */
const selfHostedEnv: Env = { ...env, DB: env.BILLING_SELF_DB, IS_CLOUD_INSTANCE: "false", ...polar };
const db = raw(env.BILLING_DB);
const admin = "/api/v1/admin";

/** Every request the Worker sends to Polar, answered by a fake. */
const polarCalls: Array<{
  url: string;
  body: Record<string, any>;
  authorization: string | null;
  version: string | null;
}> = [];
const originalFetch = globalThis.fetch;
beforeAll(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (!url.hostname.endsWith("polar.sh")) return originalFetch(input, init);
    polarCalls.push({
      url: request.url,
      body: (await request.json()) as Record<string, any>,
      authorization: request.headers.get("authorization"),
      version: request.headers.get("polar-version"),
    });
    const sent = polarCalls.at(-1)?.body ?? {};
    if (url.pathname === "/v1/checkouts/" && String(sent.customer_email ?? "").endsWith(".invalid")) {
      return Response.json(
        {
          detail: [
            { loc: ["body", "customer_email"], msg: "value is not a valid email address", input: sent.customer_email },
          ],
        },
        { status: 422 },
      );
    }
    if (url.pathname === "/v1/checkouts/") return Response.json({ id: "co_1", url: "https://buy.polar.sh/co_1" });
    if (url.pathname === "/v1/customer-sessions/") {
      return Response.json({ token: "polar_mst_x", customer_portal_url: "https://polar.sh/kladdecms/portal?x" });
    }
    return new Response("not found", { status: 404 });
  });
});
afterAll(() => {
  vi.restoreAllMocks();
});

type Client = ReturnType<typeof client>;

const signUp = async (as: Client, testEnv: Env, email: string) => {
  const response = await as.request("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password: "correct-horse-battery", name: email.split("@")[0] },
  });
  if (testEnv.IS_CLOUD_INSTANCE === "true") {
    const { pathname, search } = new URL(lastMailTo(email).link);
    as.setCookie(sessionCookie(await as.request(`${pathname}${search}`, { auth: false })));
  } else {
    as.setCookie(sessionCookie(response));
  }
  return json(await as.request("/api/v1/me"));
};

const send = async (as: Client, path: string, method = "GET", body?: unknown) => {
  const response = await as.request(`${admin}${path}`, { method, body });
  return { status: response.status, body: response.status === 204 ? {} : await json(response) };
};

const upload = (as: Client, testEnv: Env, text: string) =>
  api.request(
    `${admin}/media?filename=note.txt`,
    {
      method: "POST",
      headers: { origin, cookie: as.cookie, "content-type": "text/plain", "content-length": String(text.length) },
      body: text,
    },
    testEnv,
  );

const sign = async (body: string, id: string = crypto.randomUUID(), timestamp = Math.floor(Date.now() / 1000)) => {
  const key = await crypto.subtle.importKey("raw", secretBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`,
  };
};

const deliver = async (type: string, data: unknown, headers?: Record<string, string>) => {
  const body = JSON.stringify({ type, timestamp: new Date().toISOString(), data });
  return api.request(
    "/api/v1/billing/webhook",
    { method: "POST", headers: { "content-type": "application/json", ...(headers ?? (await sign(body))) }, body },
    billingEnv,
  );
};

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const subscription = (workspaceId: string, overrides: Record<string, unknown> = {}) => ({
  id: "sub_1",
  status: "active",
  recurring_interval: "month",
  current_period_end: inDays(30),
  cancel_at_period_end: false,
  created_at: inDays(-1),
  modified_at: inDays(-1),
  product_id: "prod-month",
  customer_id: "cus_1",
  metadata: {},
  customer: { external_id: workspaceId },
  ...overrides,
});

const planRow = async (workspaceId: string) =>
  db
    .prepare(
      "select plan, interval, status, subscription_id, cancel_at_period_end from workspace_plan where organization_id = ?",
    )
    .bind(workspaceId)
    .first<Record<string, unknown>>();

/** Fills a workspace up to `total` entries in one statement. */
const seedEntries = async (workspaceId: string, collectionId: string, total: number) => {
  const data = onPostgres ? "'{}'::json" : "'{}'";
  await db
    .prepare(
      `insert into entries (id, organization_id, collection_id, slug, data) with recursive n(i) as (select 1 union all select i + 1 from n where i < ${total}) select 'seed-' || i, ?, ?, 'seed-' || i, ${data} from n`,
    )
    .bind(workspaceId, collectionId)
    .run();
};

const ada = client(billingEnv);
let workspaceId = "";
let collectionId = "";

describe("cloud billing", () => {
  beforeAll(async () => {
    const me = await signUp(ada, billingEnv, "ada@example.com");
    workspaceId = me.workspaces[0].id;
    const created = await send(ada, "/collections", "POST", {
      slug: "posts",
      name: "Posts",
      fields: [{ name: "title", type: "text" }],
    });
    expect(created.status).toBe(201);
    collectionId = created.body.id;
  });

  it("starts a new workspace on Free, read from our database", async () => {
    const before = polarCalls.length;
    const { status, body } = await send(ada, "/billing");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      enabled: true,
      billed: true,
      exempt: false,
      plan: "free",
      canManage: true,
      subscription: null,
      limits: { entries: 1000, storageBytes: 500 * 1024 * 1024, customDomains: 0, branches: false },
      usage: { entries: 0, storageBytes: 0 },
      currency: "usd",
      prices: { usd: { month: 1000, year: 9000 }, eur: { month: 1000, year: 9000 }, dkk: { month: 7500, year: 67500 } },
    });
    expect(polarCalls.length).toBe(before);
  });

  it("caps entries at 1,000 on Free with a plan_limit error, and edits keep working", async () => {
    await seedEntries(workspaceId, collectionId, 999);
    const last = await send(ada, "/collections/posts/entries", "POST", { slug: "last", data: { title: "Last" } });
    expect(last.status).toBe(201);
    const over = await send(ada, "/collections/posts/entries", "POST", { slug: "over", data: { title: "Over" } });
    expect(over.status).toBe(402);
    expect(over.body.error).toMatchObject({ code: "plan_limit", limit: "entries" });
    expect(over.body.error.message).toContain("1,000 entries");
    const edit = await send(ada, `/entries/${last.body.id}`, "PATCH", { data: { title: "Edited" } });
    expect(edit.status).toBe(200);
  });

  it("caps media at 500 MB on Free", async () => {
    await db
      .prepare("insert into media (id, organization_id, key, filename, mime, size) values (?, ?, ?, ?, ?, ?)")
      .bind("seed-media", workspaceId, `${workspaceId}/seed`, "big.pdf", "application/pdf", 500 * 1024 * 1024 - 2)
      .run();
    const over = await upload(ada, billingEnv, "hello");
    expect(over.status).toBe(402);
    expect((await json(over)).error).toMatchObject({ code: "plan_limit", limit: "storage" });
  });

  it("refuses custom domains, branches and preview tokens on Free; history stays available", async () => {
    const domain = await api.request(
      "/api/v1/admin/custom-domains",
      {
        method: "POST",
        headers: { origin, cookie: ada.cookie, "content-type": "application/json" },
        body: JSON.stringify({ hostname: "cms.example.org" }),
      },
      billingEnv,
    );
    expect(domain.status).toBe(402);
    expect((await json(domain)).error).toMatchObject({ code: "plan_limit", limit: "custom_domains" });
    expect((await send(ada, "/custom-domains")).body.limit).toBe(0);

    expect((await send(ada, "/workspace", "PATCH", { versionControl: true })).status).toBe(200);
    const branch = await send(ada, "/branches", "POST", { name: "draft" });
    expect(branch.status).toBe(402);
    expect(branch.body.error).toMatchObject({ code: "plan_limit", limit: "branches" });
    const token = await send(ada, "/preview-tokens", "POST", { name: "Preview" });
    expect(token.status).toBe(402);
    expect(token.body.error).toMatchObject({ code: "plan_limit", limit: "preview_tokens" });
    expect((await send(ada, "/collections/posts/commits")).status).toBe(200);
  });

  it("creates a Polar checkout for the owner with the workspace as external customer", async () => {
    const before = polarCalls.length;
    const response = await ada.request(`${admin}/billing/checkout`, {
      method: "POST",
      body: { interval: "year", currency: "dkk" },
      headers: { "cf-connecting-ip": "203.0.113.7" },
    });
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ url: "https://buy.polar.sh/co_1" });
    const call = polarCalls[before];
    expect(call?.url).toBe("https://api.polar.sh/v1/checkouts/");
    expect(call?.authorization).toBe("Bearer polar_oat_test");
    expect(call?.version).toBe("2027-01");
    expect(call?.body).toMatchObject({
      products: ["prod-year", "prod-month"],
      currency: "dkk",
      external_customer_id: workspaceId,
      customer_email: "ada@example.com",
      customer_ip_address: "203.0.113.7",
      metadata: { workspace_id: workspaceId },
      success_url: "http://localhost:5173/settings?tab=billing&checkout=success",
      return_url: "http://localhost:5173/settings?tab=billing",
    });
    expect((await send(ada, "/billing/checkout", "POST", { interval: "week", currency: "usd" })).status).toBe(400);
    expect((await send(ada, "/billing/portal", "POST")).status).toBe(409);
  });

  it("retries the checkout without the prefilled email when Polar rejects it", async () => {
    const before = polarCalls.length;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const checkout = await createCheckout(billingEnv, {
      workspaceId,
      interval: "month",
      currency: "eur",
      email: "carl@mail.invalid",
      ip: null,
    });
    expect(checkout.url).toBe("https://buy.polar.sh/co_1");
    const [first, second] = polarCalls.slice(before);
    expect(first?.body.customer_email).toBe("carl@mail.invalid");
    expect(second?.body).not.toHaveProperty("customer_email");
    expect(second?.body).toMatchObject({ currency: "eur", products: ["prod-month", "prod-year"] });
    expect(String(warn.mock.calls[0]?.[0])).toContain("Polar answered 422");
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("carl@mail.invalid");
    warn.mockRestore();
  });

  it("rejects webhooks with a bad or stale signature", async () => {
    const body = JSON.stringify({ type: "subscription.active", data: subscription(workspaceId) });
    const forged = await deliver("subscription.active", subscription(workspaceId), {
      ...(await sign(body)),
      "webhook-signature": "v1,AAAA",
    });
    expect(forged.status).toBe(403);
    expect(await verifyWebhook(secret, new Headers(await sign(body, "msg_1", 1_000)), body)).toBe(false);
    expect(await verifyWebhook(secret, new Headers(await sign(body, "msg_1")), `${body} `)).toBe(false);
    expect(await verifyWebhook(secret, new Headers(await sign(body, "msg_1")), body)).toBe(true);
    expect(await planRow(workspaceId)).toBeNull();
  });

  it("upgrades on subscription.active, and limits rise at once", async () => {
    expect((await deliver("subscription.active", subscription(workspaceId))).status).toBe(202);
    expect(await planRow(workspaceId)).toMatchObject({ plan: "pro", interval: "month", status: "active" });
    const { body } = await send(ada, "/billing");
    expect(body).toMatchObject({
      plan: "pro",
      limits: { entries: 25000, customDomains: 1, branches: true },
      subscription: { interval: "month", status: "active", cancelAtPeriodEnd: false },
    });
    expect(
      (await send(ada, "/collections/posts/entries", "POST", { slug: "over", data: { title: "Over" } })).status,
    ).toBe(201);
    expect((await send(ada, "/branches", "POST", { name: "draft" })).status).toBe(201);
    expect((await send(ada, "/preview-tokens", "POST", { name: "Preview" })).status).toBe(201);
    expect((await upload(ada, billingEnv, "hello")).status).toBe(201);
    const already = await send(ada, "/billing/checkout", "POST", { interval: "month", currency: "usd" });
    expect(already.status).toBe(409);
  });

  it("opens the customer portal by Polar customer id", async () => {
    const before = polarCalls.length;
    const { status, body } = await send(ada, "/billing/portal", "POST");
    expect(status).toBe(200);
    expect(body).toEqual({ url: "https://polar.sh/kladdecms/portal?x" });
    expect(polarCalls[before]?.body).toEqual({
      customer_id: "cus_1",
      return_url: "http://localhost:5173/settings?tab=billing",
    });
  });

  it("is idempotent: replays change nothing and older events are dropped", async () => {
    const canceled = subscription(workspaceId, { cancel_at_period_end: true, modified_at: inDays(0) });
    expect((await deliver("subscription.canceled", canceled)).status).toBe(202);
    expect((await deliver("subscription.canceled", canceled)).status).toBe(202);
    expect(await planRow(workspaceId)).toMatchObject({ status: "active", cancel_at_period_end: 1 });
    // The earlier "active" event arriving late doesn't undo the cancellation.
    expect((await deliver("subscription.updated", subscription(workspaceId))).status).toBe(202);
    expect(await planRow(workspaceId)).toMatchObject({ status: "active", cancel_at_period_end: 1 });
    // Still Pro until the period ends.
    expect((await send(ada, "/billing")).body).toMatchObject({
      plan: "pro",
      subscription: { cancelAtPeriodEnd: true },
    });
    // Events for other products or unknown workspaces are acknowledged and ignored.
    expect((await deliver("subscription.active", subscription(workspaceId, { product_id: "other" }))).status).toBe(202);
    expect(
      (await deliver("subscription.active", subscription("nope", { id: "sub_x", modified_at: inDays(0) }))).status,
    ).toBe(202);
    expect(await planRow(workspaceId)).toMatchObject({ subscription_id: "sub_1" });
  });

  it("downgrades on revoke without deleting anything; the cron then detaches the custom domain", async () => {
    await db
      .prepare(
        "insert into custom_domains (id, organization_id, hostname, cloudflare_id, status, records, errors) values (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind("dom-1", workspaceId, "cms.example.org", "cf-1", "active", "[]", "[]")
      .run();
    const removed: Array<string> = [];
    const hostnames = Layer.succeed(Hostnames, {
      create: () => Effect.die("unused"),
      get: () => Effect.succeed(undefined),
      remove: (id: string) => Effect.sync(() => void removed.push(id)),
    });
    const sweep = () =>
      Effect.runPromise(detachLapsed(billingEnv).pipe(Effect.provide(Db.layer(billingEnv)), Effect.provide(hostnames)));
    expect(await sweep()).toBe(0);

    const revoked = subscription(workspaceId, {
      status: "canceled",
      cancel_at_period_end: false,
      current_period_end: inDays(-5),
      modified_at: inDays(0.01),
    });
    expect((await deliver("subscription.revoked", revoked)).status).toBe(202);
    const { body } = await send(ada, "/billing");
    expect(body).toMatchObject({ plan: "free", usage: { entries: 1001 } });
    expect((await send(ada, "/branches")).status).toBe(200);
    expect((await send(ada, "/branches", "POST", { name: "another" })).status).toBe(402);
    expect((await send(ada, "/collections/posts/entries", "POST", { slug: "x", data: {} })).status).toBe(402);
    expect((await send(ada, `/entries/seed-1`, "PATCH", { data: { title: "Still editable" } })).status).toBe(200);

    expect(await sweep()).toBe(1);
    expect(removed).toEqual(["cf-1"]);
    expect(await db.prepare("select id from custom_domains where id = ?").bind("dom-1").first()).toBeNull();
  });

  it("only lets owners see the subscription and manage billing", async () => {
    const bob = client(billingEnv);
    await signUp(bob, billingEnv, "bob@example.com");
    const bobUser = await db
      .prepare('select id from "user" where email = ?')
      .bind("bob@example.com")
      .first<{ id: string }>();
    await db
      .prepare("insert into member (id, organization_id, user_id, role, created_at) values (?, ?, ?, ?, ?)")
      .bind("member-bob", workspaceId, bobUser?.id, "member", onPostgres ? new Date().toISOString() : Date.now())
      .run();
    await bob.request("/api/auth/organization/set-active", { method: "POST", body: { organizationId: workspaceId } });
    const view = await send(bob, "/billing");
    expect(view.body).toMatchObject({ canManage: false, subscription: null });
    expect((await send(bob, "/billing/checkout", "POST", { interval: "month", currency: "usd" })).status).toBe(403);
  });

  it("exempts the instance admin's own workspaces", async () => {
    const owner = client(billingEnv);
    const me = await signUp(owner, billingEnv, "admin@example.com");
    expect(me.user.isInstanceAdmin).toBe(true);
    const { body } = await send(owner, "/billing");
    expect(body).toMatchObject({
      exempt: true,
      billed: false,
      limits: { entries: null, customDomains: 1, branches: true },
    });
    expect((await send(owner, "/workspace", "PATCH", { versionControl: true })).status).toBe(200);
    expect((await send(owner, "/branches", "POST", { name: "draft" })).status).toBe(201);
    expect((await send(owner, "/billing/checkout", "POST", { interval: "month", currency: "usd" })).status).toBe(409);
  });

  it("never detaches a domain from a Free workspace that never paid, or from the instance admin's", async () => {
    const workspaceOf = async (email: string) =>
      (
        await db
          .prepare(
            'select m.organization_id as id from member m join "user" u on u.id = m.user_id where u.email = ? and m.role = ?',
          )
          .bind(email, "owner")
          .first<{ id: string }>()
      )?.id ?? "";
    const bobWorkspace = await workspaceOf("bob@example.com");
    const adminWorkspace = await workspaceOf("admin@example.com");
    expect(bobWorkspace).not.toBe("");
    expect(adminWorkspace).not.toBe("");
    const addDomain = (id: string, workspace: string, hostname: string) =>
      db
        .prepare(
          "insert into custom_domains (id, organization_id, hostname, cloudflare_id, status, records, errors) values (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(id, workspace, hostname, `cf-${id}`, "active", "[]", "[]")
        .run();
    await addDomain("dom-free", bobWorkspace, "free.example.org");
    await addDomain("dom-admin", adminWorkspace, "content.example.org");
    // The admin's workspace even has a paid plan that ended long ago: still exempt.
    const ended = onPostgres ? new Date(Date.now() - 30 * 86_400_000).toISOString() : Date.now() - 30 * 86_400_000;
    await db
      .prepare(
        "insert into workspace_plan (organization_id, plan, interval, status, current_period_end, cancel_at_period_end, synced_at) values (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(adminWorkspace, "pro", "month", "canceled", ended, onPostgres ? false : 0, ended)
      .run();
    const removed: Array<string> = [];
    const hostnames = Layer.succeed(Hostnames, {
      create: () => Effect.die("unused"),
      get: () => Effect.succeed(undefined),
      remove: (id: string) => Effect.sync(() => void removed.push(id)),
    });
    const swept = await Effect.runPromise(
      detachLapsed(billingEnv).pipe(Effect.provide(Db.layer(billingEnv)), Effect.provide(hostnames)),
    );
    expect(swept).toBe(0);
    expect(removed).toEqual([]);
    const left = await db
      .prepare("select count(*) as n from custom_domains where id in (?, ?)")
      .bind("dom-free", "dom-admin")
      .first<{ n: number }>();
    expect(Number(left?.n)).toBe(2);
  });

  it("exempts the workspaces owned by EXEMPT_EMAILS accounts on every path, case-insensitively", async () => {
    const exemptEnv: Env = { ...billingEnv, EXEMPT_EMAILS: " other@example.net , BOB@Example.com " };
    const bobWorkspace =
      (
        await db
          .prepare(
            'select m.organization_id as id from member m join "user" u on u.id = m.user_id where u.email = ? and m.role = ?',
          )
          .bind("bob@example.com", "owner")
          .first<{ id: string }>()
      )?.id ?? "";
    const before = await Effect.runPromise(
      Db.use((d) => d.run((database) => entitlementFor(billingEnv, database, bobWorkspace))).pipe(
        Effect.provide(Db.layer(billingEnv)),
      ),
    );
    expect(before).toMatchObject({ exempt: false, billed: true, plan: "free" });
    const after = await Effect.runPromise(
      Db.use((d) => d.run((database) => entitlementFor(exemptEnv, database, bobWorkspace))).pipe(
        Effect.provide(Db.layer(exemptEnv)),
      ),
    );
    expect(after).toMatchObject({
      exempt: true,
      billed: false,
      limits: { entries: null, requests: null, branches: true },
    });
    expect(exemptEmails(exemptEnv)).toEqual(["other@example.net", "bob@example.com"]);
    // The cron uses the same rule: even after a paid period ends, an exempt workspace keeps its domain.
    const ended = onPostgres ? new Date(Date.now() - 30 * 86_400_000).toISOString() : Date.now() - 30 * 86_400_000;
    await db
      .prepare(
        "insert into workspace_plan (organization_id, plan, interval, status, current_period_end, cancel_at_period_end, synced_at) values (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(bobWorkspace, "pro", "month", "canceled", ended, onPostgres ? false : 0, ended)
      .run();
    const hostnames = Layer.succeed(Hostnames, {
      create: () => Effect.die("unused"),
      get: () => Effect.succeed(undefined),
      remove: () => Effect.void,
    });
    const sweep = (testEnv: Env) =>
      Effect.runPromise(detachLapsed(testEnv).pipe(Effect.provide(Db.layer(testEnv)), Effect.provide(hostnames)));
    expect(await sweep(exemptEnv)).toBe(0);
    expect(await db.prepare("select id from custom_domains where id = ?").bind("dom-free").first()).not.toBeNull();
    // Without the exemption the same workspace's ended plan would lapse.
    expect(await sweep(billingEnv)).toBe(1);
  });

  it("turns MCP limit errors into a tool error that says what to do", () => {
    const result = toolError(
      new PlanLimit({ limit: "entries", message: "This workspace has reached the 1,000 entries" }),
    );
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: "This workspace has reached the 1,000 entries" }]);
    expect(result.structuredContent).toMatchObject({ error: { code: "plan_limit", limit: "entries" } });
  });
});

describe("pricing for the landing page", () => {
  it("answers with Pro's prices and a currency from the visitor's country, readable cross-origin", async () => {
    const response = await api.request("/api/v1/pricing", {}, billingEnv);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await json(response)).toEqual({
      currency: "usd",
      prices: { usd: { month: 1000, year: 9000 }, eur: { month: 1000, year: 9000 }, dkk: { month: 7500, year: 67500 } },
    });
  });
});

describe("self-hosted", () => {
  it("has no billing, no limits beyond the instance's own, and never calls Polar", async () => {
    const before = polarCalls.length;
    const owner = client(selfHostedEnv);
    await signUp(owner, selfHostedEnv, "admin@example.com");
    expect((await send(owner, "/collections", "POST", { slug: "posts", name: "Posts", fields: [] })).status).toBe(201);
    expect((await send(owner, "/workspace", "PATCH", { versionControl: true })).status).toBe(200);
    expect((await send(owner, "/branches", "POST", { name: "draft" })).status).toBe(201);
    expect((await send(owner, "/preview-tokens", "POST", { name: "Preview" })).status).toBe(201);
    expect((await send(owner, "/collections/posts/entries", "POST", { slug: "a", data: {} })).status).toBe(201);
    const { body } = await send(owner, "/billing");
    expect(body).toMatchObject({ enabled: false, billed: false, limits: { entries: null, customDomains: 1 } });
    expect((await send(owner, "/billing/checkout", "POST", { interval: "month", currency: "usd" })).status).toBe(404);
    expect((await send(owner, "/billing/portal", "POST")).status).toBe(404);
    const webhook = await api.request("/api/v1/billing/webhook", { method: "POST", body: "{}" }, selfHostedEnv);
    expect(webhook.status).toBe(404);
    expect(polarCalls.length).toBe(before);
  });
});
