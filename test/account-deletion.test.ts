import { env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app as api } from "../src/api/app";
import { accountDeletion, customDomains, oauthClient, oauthConsent, user, workspacePlan } from "../src/db/schema";
import { flushDeletions, runDeletion, sweepDeletions } from "../src/services/account-deletion";
import { databaseFor } from "../src/services/db";
import { capturedMail } from "../src/services/mailer";
import { monthOf } from "../src/services/request-limits";
import { onPostgres, raw } from "./db";
import { client, json, lastMailTo, origin, sessionCookie } from "./helpers";

const deletionEnv: Env = {
  ...env,
  DB: env.ACCOUNT_DB,
  IS_CLOUD_INSTANCE: "true",
  POLAR_ACCESS_TOKEN: "polar_oat_test",
  POLAR_WEBHOOK_SECRET: "whsec_dGVzdA==",
  POLAR_PRODUCT_PRO_MONTHLY: "prod-month",
  POLAR_PRODUCT_PRO_YEARLY: "prod-year",
  CF_SAAS_TOKEN: "cf-test",
  CF_ZONE_ID: "zone-test",
  CUSTOM_DOMAIN_TARGET: "customers.kladdecms.com",
};
const db = databaseFor(deletionEnv);
const sql = raw(env.ACCOUNT_DB);
const password = "correct-horse-battery";

/** Requests the deletion job sends out: Polar revokes and Cloudflare custom hostname deletes. */
const outbound: Array<{ method: string; url: string }> = [];
let polarFails = false;
const originalFetch = globalThis.fetch;
beforeAll(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname.endsWith("polar.sh")) {
      outbound.push({ method: request.method, url: url.pathname });
      return polarFails ? new Response("upstream down", { status: 502 }) : new Response(null, { status: 204 });
    }
    if (url.hostname === "api.cloudflare.com") {
      outbound.push({ method: request.method, url: url.pathname });
      return Response.json({ success: true, result: { id: url.pathname.split("/").pop() } });
    }
    return originalFetch(input, init);
  });
});
afterAll(() => {
  vi.restoreAllMocks();
});

type Client = ReturnType<typeof client>;
let signUps = 0;

const signUp = async (as: Client, email: string, name: string) => {
  await as.request("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password, name },
    headers: { "cf-connecting-ip": `198.51.100.${++signUps}` },
  });
  const { pathname, search } = new URL(lastMailTo(email).link);
  as.setCookie(sessionCookie(await as.request(`${pathname}${search}`, { auth: false })));
  const me = await json(await as.request("/api/v1/me"));
  return { userId: me.user.id as string, workspaceId: me.activeWorkspaceId as string };
};

const send = async (as: Client, path: string, method = "GET", body?: unknown) => {
  const response = await as.request(path, { method, body });
  return { status: response.status, body: response.status === 204 ? {} : await json(response) };
};

const upload = (as: Client, text: string) =>
  api.request(
    "/api/v1/admin/media?filename=note.txt",
    {
      method: "POST",
      headers: { origin, cookie: as.cookie, "content-type": "text/plain", "content-length": String(text.length) },
      body: text,
    },
    deletionEnv,
  );

const tables = async () => {
  const query = onPostgres
    ? "select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'"
    : "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_cf_%' and name <> 'd1_migrations'";
  const { results } = await sql.prepare(query).all<{ name: string }>();
  return results.map((row) => row.name);
};

/** Every table, every row: where the account's id or email still appears. */
const leftovers = async (needles: ReadonlyArray<string>) => {
  const found: Array<string> = [];
  for (const table of await tables()) {
    const { results } = await sql.prepare(`select * from "${table}"`).all<Record<string, unknown>>();
    for (const row of results) {
      const text = JSON.stringify(row).toLowerCase();
      for (const needle of needles) if (text.includes(needle.toLowerCase())) found.push(`${table}: ${needle}`);
    }
  }
  return found;
};

const ada = client(deletionEnv);
const carol = client(deletionEnv);
const dan = client(deletionEnv);
let adaId = "";
let adaWorkspace = "";
let carolWorkspace = "";
let carolEntry = "";

describe("deleting an account on the cloud", () => {
  beforeAll(async () => {
    ({ userId: adaId, workspaceId: adaWorkspace } = await signUp(ada, "ada@example.com", "Ada"));
    ({ workspaceId: carolWorkspace } = await signUp(carol, "carol@example.com", "Carol"));
    await signUp(dan, "dan@example.com", "Dan");

    // Ada's own workspace: Pro, with content, media, a custom domain, an app grant and API traffic.
    await db.insert(workspacePlan).values({
      organizationId: adaWorkspace,
      plan: "pro",
      interval: "month",
      status: "active",
      subscriptionId: "sub_ada",
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      syncedAt: new Date(),
    });
    expect(
      (await send(ada, "/api/v1/admin/collections", "POST", { slug: "posts", name: "Posts", fields: [] })).status,
    ).toBe(201);
    expect((await send(ada, "/api/v1/admin/collections/posts/entries", "POST", { slug: "a", data: {} })).status).toBe(
      201,
    );
    expect((await send(ada, "/api/v1/admin/workspace", "PATCH", { versionControl: true })).status).toBe(200);
    expect((await send(ada, "/api/v1/admin/branches", "POST", { name: "draft" })).status).toBe(201);
    expect((await send(ada, "/api/v1/admin/preview-tokens", "POST", { name: "Preview" })).status).toBe(201);
    expect((await upload(ada, "hello from ada")).status).toBe(201);
    await db.insert(customDomains).values({
      id: "dom-ada",
      organizationId: adaWorkspace,
      hostname: "cms.ada.example",
      cloudflareId: "cf-host-ada",
      status: "active",
      records: [],
      errors: [],
    });
    const now = new Date();
    await db.insert(oauthClient).values({
      id: "client-ada",
      clientId: "client-ada",
      userId: adaId,
      name: "Ada's agent",
      redirectUris: ["http://127.0.0.1:1/cb"],
    });
    await db.insert(oauthConsent).values({
      id: "consent-ada",
      clientId: "client-ada",
      userId: adaId,
      referenceId: adaWorkspace,
      scopes: ["content:read"],
      createdAt: now,
      updatedAt: now,
    });
    await env.REQUEST_COUNTER.get(env.REQUEST_COUNTER.idFromName(adaWorkspace)).hit(monthOf(Date.now()));

    // Carol's workspace, where Ada is an admin and Dan a member.
    await db.insert(workspacePlan).values({
      organizationId: carolWorkspace,
      plan: "pro",
      interval: "month",
      status: "active",
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      syncedAt: new Date(),
    });
    for (const [who, email, role] of [
      [ada, "ada@example.com", "admin"],
      [dan, "dan@example.com", "member"],
    ] as const) {
      const invited = await send(carol, "/api/v1/admin/members/invitations", "POST", { email, role });
      expect((await send(who, `/api/v1/invitations/${invited.body.id}/accept`, "POST")).status).toBe(200);
    }
    await ada.request("/api/auth/organization/set-active", {
      method: "POST",
      body: { organizationId: carolWorkspace },
    });
    expect(
      (await send(ada, "/api/v1/admin/collections", "POST", { slug: "notes", name: "Notes", fields: [] })).status,
    ).toBe(201);
    carolEntry = (await send(ada, "/api/v1/admin/collections/notes/entries", "POST", { slug: "by-ada", data: {} })).body
      .id;
    await ada.request("/api/auth/organization/set-active", { method: "POST", body: { organizationId: adaWorkspace } });
  });

  it("shows what goes, what Ada leaves, and blocks Carol while she owns a workspace others are in", async () => {
    expect((await send(ada, "/api/v1/account/deletion")).body).toMatchObject({
      deletes: [{ id: adaWorkspace, name: "Ada", entries: 1, mediaBytes: 14 }],
      leaves: [{ id: carolWorkspace }],
      blockers: [],
    });
    const plan = await send(carol, "/api/v1/account/deletion");
    expect(plan.body).toMatchObject({ deletes: [], leaves: [], blockers: [{ id: carolWorkspace, name: "Carol" }] });
    const refused = await send(carol, "/api/v1/account/deletion", "POST", { email: "carol@example.com", password });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain("Carol");
  });

  it("asks for the typed email and the password", async () => {
    expect(
      (await send(ada, "/api/v1/account/deletion", "POST", { email: "someone@example.com", password })).status,
    ).toBe(400);
    const wrong = await send(ada, "/api/v1/account/deletion", "POST", { email: "ada@example.com", password: "nope" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.issues[0].path).toBe("body.password");
    expect((await send(client(deletionEnv), "/api/v1/account/deletion")).status).toBe(401);
  });

  it("deletes Ada's account, her own workspace with everything outside the database, and nothing of Carol's", async () => {
    const accepted = await send(ada, "/api/v1/account/deletion", "POST", { email: " Ada@Example.com ", password });
    expect(accepted).toEqual({ status: 202, body: { deleting: true, workspaces: 1 } });
    // Locked out at once.
    expect((await ada.request("/api/v1/me")).status).toBe(401);
    expect(
      (
        await ada.request("/api/auth/sign-in/email", {
          method: "POST",
          body: { email: "ada@example.com", password },
          auth: false,
        })
      ).status,
    ).not.toBe(200);
    await flushDeletions();

    expect(outbound).toEqual(
      expect.arrayContaining([
        { method: "DELETE", url: "/v1/subscriptions/sub_ada" },
        { method: "DELETE", url: "/client/v4/zones/zone-test/custom_hostnames/cf-host-ada" },
      ]),
    );
    expect((await env.STORAGE.list({ prefix: `w/${adaWorkspace}/` })).objects).toEqual([]);
    expect(await env.REQUEST_COUNTER.get(env.REQUEST_COUNTER.idFromName(adaWorkspace)).count(monthOf(Date.now()))).toBe(
      0,
    );
    expect(await db.select().from(accountDeletion)).toEqual([]);
    expect(await leftovers([adaId, "ada@example.com", adaWorkspace])).toEqual([]);

    // Carol's workspace keeps what Ada wrote there, without her name; Carol and Dan are untouched.
    const entry = await send(carol, `/api/v1/admin/entries/${carolEntry}`);
    expect(entry.status).toBe(200);
    const commits = await sql.prepare("select author_id from commits where target_id = ?").bind(carolEntry).all();
    expect(commits.results.length).toBeGreaterThan(0);
    expect(commits.results.every((row) => row.author_id === null)).toBe(true);
    const members = (await send(carol, "/api/v1/admin/members")).body.members.map((m: { email: string }) => m.email);
    expect(members).toEqual(["carol@example.com", "dan@example.com"]);

    const mail = capturedMail.findLast((candidate) => candidate.to === "ada@example.com");
    expect(mail?.subject).toBe("Your kladde account is deleted");
    expect(mail?.text).toContain("7 more days");
  });

  it("lets Carol go once Dan owns her workspace too: she just leaves it", async () => {
    const danId = (await send(carol, "/api/v1/admin/members")).body.members.find(
      (m: { email: string }) => m.email === "dan@example.com",
    ).id;
    expect((await send(carol, `/api/v1/admin/members/${danId}`, "PATCH", { role: "owner" })).status).toBe(200);
    expect((await send(carol, "/api/v1/account/deletion")).body).toMatchObject({
      deletes: [],
      leaves: [{ id: carolWorkspace }],
      blockers: [],
    });
    const carolId = (await json(await carol.request("/api/v1/me"))).user.id;
    expect(
      (await send(carol, "/api/v1/account/deletion", "POST", { email: "carol@example.com", password })).status,
    ).toBe(202);
    await flushDeletions();
    expect(await leftovers([carolId, "carol@example.com"])).toEqual([]);
    expect((await send(dan, "/api/v1/admin/members")).body.members).toEqual([
      expect.objectContaining({ email: "dan@example.com", role: "owner" }),
    ]);
  });

  it("resumes after a failed step and after running out of time, and re-runs do nothing", async () => {
    const erin = client(deletionEnv);
    const { userId: erinId, workspaceId: erinWorkspace } = await signUp(erin, "erin@example.com", "Erin");
    await db.insert(workspacePlan).values({
      organizationId: erinWorkspace,
      plan: "pro",
      interval: "year",
      status: "active",
      subscriptionId: "sub_erin",
      currentPeriodEnd: new Date(Date.now() + 300 * 86_400_000),
      syncedAt: new Date(),
    });
    expect((await upload(erin, "one")).status).toBe(201);
    expect((await upload(erin, "two")).status).toBe(201);

    polarFails = true;
    const mailsBefore = capturedMail.length;
    expect((await send(erin, "/api/v1/account/deletion", "POST", { email: "erin@example.com", password })).status).toBe(
      202,
    );
    await flushDeletions();
    const [failed] = await db.select().from(accountDeletion).where(eq(accountDeletion.userId, erinId));
    expect(failed).toMatchObject({ attempts: 1, lockedUntil: null });
    expect(failed?.lastError).toContain("502");
    expect(failed?.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    // Nothing was deleted past the failed step, and the account is already locked out.
    expect((await env.STORAGE.list({ prefix: `w/${erinWorkspace}/` })).objects).toHaveLength(2);
    expect(await db.select({ id: user.id }).from(user).where(eq(user.id, erinId))).toHaveLength(1);
    expect((await erin.request("/api/v1/me")).status).toBe(401);
    expect(capturedMail.slice(mailsBefore).filter((m) => m.to === "erin@example.com")).toEqual([]);

    polarFails = false;
    // Out of time right after the first page of media: the next run carries on.
    expect(await runDeletion(deletionEnv, failed?.id ?? "", 0)).toBe("continues");
    expect((await env.STORAGE.list({ prefix: `w/${erinWorkspace}/` })).objects).toEqual([]);
    // The cron sweep picks it up from there.
    expect(await sweepDeletions(deletionEnv)).toEqual(["done"]);
    expect(await runDeletion(deletionEnv, failed?.id ?? "")).toBe("missing");
    expect(outbound.filter((call) => call.url === "/v1/subscriptions/sub_erin").length).toBeGreaterThanOrEqual(2);
    expect(await leftovers([erinId, "erin@example.com", erinWorkspace])).toEqual([]);
  });
});

describe("deleting an account when self-hosted", () => {
  it("doesn't exist", async () => {
    const selfHosted: Env = { ...deletionEnv, IS_CLOUD_INSTANCE: "false" };
    const response = await api.request("/api/v1/account/deletion", { headers: { origin } }, selfHosted);
    expect([401, 404]).toContain(response.status);
  });
});
