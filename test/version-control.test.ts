import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { onPostgres, raw } from "./db";
import { client, json, lastMailTo, sessionCookie } from "./helpers";

const vcEnv: Env = { ...env, DB: env.VC_DB, IS_CLOUD_INSTANCE: "true" };
const admin = "/api/v1/admin";
const db = raw(env.VC_DB);

type Client = ReturnType<typeof client>;
const ada = client(vcEnv);
const bob = client(vcEnv);
let slug = "";
let workspaceId = "";
let entryId = "";
let collectionCommit = "";

const signUp = async (as: Client, email: string) => {
  await as.request("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password: "correct-horse-battery", name: email.split("+")[0] },
  });
  const { pathname, search } = new URL(lastMailTo(email).link);
  as.setCookie(sessionCookie(await as.request(`${pathname}${search}`, { auth: false })));
  return json(await as.request("/api/v1/me"));
};

const send = async (as: Client, path: string, method = "GET", body?: unknown, headers?: Record<string, string>) => {
  const response = await as.request(`${admin}${path}`, { method, body, headers });
  return { status: response.status, body: response.status === 204 ? {} : await json(response) };
};

/** Every version control endpoint, as [method, path, body]. */
const gated = (): ReadonlyArray<readonly [string, string, unknown?]> => [
  ["GET", `/entries/${entryId}/commits`],
  ["POST", `/entries/${entryId}/restore`, { commit: collectionCommit }],
  ["GET", "/collections/posts/commits"],
  ["POST", "/collections/posts/restore", { commit: collectionCommit }],
  ["GET", `/commits/${collectionCommit}`],
  ["GET", "/branches"],
  ["POST", "/branches", { name: "x" }],
  ["DELETE", "/branches/x"],
  ["POST", "/branch", { name: "x" }],
  ["GET", "/change-requests"],
  ["POST", "/change-requests", { branch: "x", title: "X" }],
  ["GET", "/change-requests/1"],
  ["POST", "/change-requests/1/comments", { body: "Hi" }],
  ["POST", "/change-requests/1/approve"],
  ["POST", "/change-requests/1/close"],
  ["POST", "/change-requests/1/reopen"],
  ["POST", "/change-requests/1/merge", {}],
  ["GET", "/preview-tokens"],
  ["POST", "/preview-tokens", { name: "x" }],
  ["DELETE", "/preview-tokens/x"],
];

beforeAll(async () => {
  const me = await signUp(ada, "ada+vc@example.com");
  slug = me.workspaces[0].slug;
  workspaceId = me.workspaces[0].id;
  await signUp(bob, "bob+vc@example.com");
  await send(ada, "/collections", "POST", { slug: "posts", name: "Posts", fields: [{ name: "title", type: "text" }] });
  entryId = (await send(ada, "/collections/posts/entries", "POST", { slug: "a", data: { title: "A" } })).body.id;
  const row = await db
    .prepare("select id from commits where kind = 'collection' and organization_id = ?")
    .bind(workspaceId)
    .first<{ id: string }>();
  collectionCommit = row?.id ?? "";
});

describe("version control off (the default)", () => {
  it("is off for a new workspace, while commits are still written", async () => {
    const me = await json(await ada.request("/api/v1/me"));
    expect(me.workspaces[0]).toMatchObject({ versionControl: false, role: "owner" });
    expect((await send(ada, "/workspace")).body).toEqual({
      versionControl: false,
      canManage: true,
      openBranches: [],
      openRequests: [],
    });
    const commits = await db
      .prepare("select count(*) as n from commits where organization_id = ?")
      .bind(workspaceId)
      .first();
    expect(commits).toEqual({ n: 2 });
  });

  it("answers 404 version_control_disabled on every version control endpoint", async () => {
    for (const [method, path, body] of gated()) {
      const response = await send(ada, path, method, body);
      expect([method, path, response.status, response.body.error?.code]).toEqual([
        method,
        path,
        404,
        "version_control_disabled",
      ]);
    }
  });

  it("rejects ?ref= on the admin and public APIs and ignores a branch cookie", async () => {
    expect((await send(ada, `/entries/${entryId}?ref=main`)).status).toBe(200);
    expect((await send(ada, `/entries/${entryId}?ref=draft`)).body.error.code).toBe("version_control_disabled");
    const preview = await ada.request(`/api/v1/w/${slug}/entries?ref=draft`, {
      auth: false,
      headers: { authorization: "Bearer kpt_x" },
    });
    expect(preview.status).toBe(404);
    expect((await json(preview)).error.code).toBe("version_control_disabled");
    expect((await ada.request(`/api/v1/w/${slug}/entries`, { auth: false })).status).toBe(200);
    const withCookie = await send(ada, `/entries/${entryId}`, "GET", undefined, {
      cookie: `${ada.cookie}; kladde_branch=whatever`,
    });
    expect(withCookie.status).toBe(200);
  });
});

describe("the switch", () => {
  it("lets only owners turn it on", async () => {
    await db
      .prepare(
        `insert into member (id, organization_id, user_id, role, created_at) select 'm-bob', ?, id, 'member', ? from "user" where email = 'bob+vc@example.com'`,
      )
      .bind(workspaceId, onPostgres ? new Date() : Date.now())
      .run();
    await bob.request("/api/auth/organization/set-active", { method: "POST", body: { organizationId: workspaceId } });
    const bobSettings = await send(bob, "/workspace");
    expect(bobSettings.body).toMatchObject({ canManage: false });
    expect((await send(bob, "/workspace", "PATCH", { versionControl: true })).status).toBe(403);
    const on = await send(ada, "/workspace", "PATCH", { versionControl: true });
    expect(on.status).toBe(200);
    expect(on.body.versionControl).toBe(true);
    expect((await send(ada, `/entries/${entryId}/commits`)).body.data).toHaveLength(1);
    expect((await json(await ada.request("/api/v1/me"))).workspaces[0].versionControl).toBe(true);
  });

  it("refuses to turn off while a branch or change request is open, and lists them", async () => {
    await send(ada, "/branches", "POST", { name: "draft" });
    await send(ada, `/entries/${entryId}?ref=draft`, "PATCH", { data: { title: "B" } });
    await send(ada, "/change-requests", "POST", { branch: "draft", title: "Retitle" });
    await send(ada, "/branches", "POST", { name: "loose" });
    expect((await send(ada, "/workspace")).body).toMatchObject({
      openBranches: expect.arrayContaining([
        { name: "draft", request: 1 },
        { name: "loose", request: null },
      ]),
      openRequests: [{ number: 1, title: "Retitle" }],
    });
    const refused = await send(ada, "/workspace", "PATCH", { versionControl: false });
    expect(refused.status).toBe(409);

    await send(ada, "/change-requests/1/merge", "POST", {});
    await send(ada, "/branches/loose", "DELETE");
    const off = await send(ada, "/workspace", "PATCH", { versionControl: false });
    expect(off.status).toBe(200);
    expect((await send(ada, "/branches")).body.error.code).toBe("version_control_disabled");
    expect((await send(ada, `/entries/${entryId}`)).body.data.title).toBe("B");
  });
});

// D1 migrations: the Postgres baseline starts after them.
it.skipIf(onPostgres)("turns version control on in the migration only for workspaces already using it", async () => {
  const target = env.VC_MIGRATION_DB;
  const migrations = env.TEST_MIGRATIONS;
  const index = migrations.findIndex((migration) => migration.name.startsWith("0010"));
  await applyD1Migrations(target, migrations.slice(0, index));
  const now = Date.now();
  const org = (id: string) =>
    target.prepare("insert into organization (id, name, slug, created_at) values (?, ?, ?, ?)").bind(id, id, id, now);
  await target.batch([
    org("plain"),
    org("with-branch"),
    org("with-request"),
    org("with-closed-request"),
    org("with-token"),
    target
      .prepare("insert into branches (id, organization_id, name, merged_at) values ('b1', 'with-branch', 'x', ?)")
      .bind(now),
    target.prepare("insert into branches (id, organization_id, name) values ('b2', 'with-request', 'y')"),
    target.prepare("insert into branches (id, organization_id, name) values ('b3', 'with-closed-request', 'z')"),
    target.prepare("delete from branches where id = 'b3'"),
    target.prepare(
      "insert into change_requests (id, organization_id, number, branch_name, title, status) values ('c1', 'with-request', 1, 'y', 'Y', 'open'), ('c2', 'with-closed-request', 1, 'z', 'Z', 'closed')",
    ),
    target.prepare(
      "insert into preview_tokens (id, organization_id, name, token_hash) values ('t1', 'with-token', 't', 'h')",
    ),
  ]);
  await applyD1Migrations(target, migrations);
  const { results } = await target.prepare("select id, version_control from organization order by id").all();
  expect(results).toEqual([
    { id: "plain", version_control: 0 },
    { id: "with-branch", version_control: 1 },
    { id: "with-closed-request", version_control: 0 },
    { id: "with-request", version_control: 1 },
    { id: "with-token", version_control: 1 },
  ]);
});
