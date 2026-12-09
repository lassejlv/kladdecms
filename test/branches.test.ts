import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { raw } from "./db";
import { client, json, lastMailTo, sessionCookie } from "./helpers";

const branchEnv: Env = { ...env, DB: env.BRANCH_DB, IS_CLOUD_INSTANCE: "true" };
const admin = "/api/v1/admin";
const password = "correct-horse-battery";
const db = raw(env.BRANCH_DB);

type Client = ReturnType<typeof client>;

const signUp = async (as: Client, email: string, name: string) => {
  await as.request("/api/auth/sign-up/email", { method: "POST", body: { email, password, name } });
  const { pathname, search } = new URL(lastMailTo(email).link);
  as.setCookie(sessionCookie(await as.request(`${pathname}${search}`, { auth: false })));
  await as.request("/api/v1/admin/workspace", { method: "PATCH", body: { versionControl: true } });
  const me = await json(await as.request("/api/v1/me"));
  return me.workspaces[0].slug as string;
};

const ada = client(branchEnv);
const bob = client(branchEnv);
let slug = "";
let bobSlug = "";
const pub = (path: string) => `/api/v1/w/${slug}${path}`;

const send = async (as: Client, path: string, method = "GET", body?: unknown, headers?: Record<string, string>) => {
  const response = await as.request(`${admin}${path}`, { method, body, headers });
  return {
    status: response.status,
    headers: response.headers,
    body: response.status === 204 ? {} : await json(response),
  };
};
const onBranch = (path: string) => `${path}${path.includes("?") ? "&" : "?"}ref=draft-1`;
const read = async (path: string, headers?: Record<string, string>) => {
  const response = await ada.request(path, { auth: false, headers });
  return { status: response.status, headers: response.headers, body: await json(response) };
};

let live = "";
let untouched = "";
let token = "";

beforeAll(async () => {
  slug = await signUp(ada, "ada+branches@example.com", "Ada");
  bobSlug = await signUp(bob, "bob+branches@example.com", "Bob");
  await send(ada, "/collections", "POST", {
    slug: "posts",
    name: "Posts",
    fields: [
      { name: "title", type: "text", required: true },
      { name: "body", type: "markdown" },
    ],
  });
  live = (await send(ada, "/collections/posts/entries", "POST", { slug: "live", data: { title: "Live" } })).body.id;
  await send(ada, `/entries/${live}/publish`, "POST");
  untouched = (
    await send(ada, "/collections/posts/entries", "POST", { slug: "untouched", data: { title: "Untouched" } })
  ).body.id;
  await send(ada, `/entries/${untouched}/publish`, "POST");
});

describe("branches", () => {
  it("creates a branch in one insert and lists it", async () => {
    const created = await send(ada, "/branches", "POST", { name: "draft-1" });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ id: expect.any(String), name: "draft-1" });
    expect((await send(ada, "/branches", "POST", { name: "draft-1" })).status).toBe(409);
    expect((await send(ada, "/branches", "POST", { name: "main" })).status).toBe(400);
    const listed = await send(ada, "/branches");
    expect(listed.body).toEqual({
      data: [
        expect.objectContaining({ name: "draft-1", changes: 0, createdBy: expect.objectContaining({ name: "Ada" }) }),
      ],
      current: null,
    });
    expect((await send(ada, onBranch("/collections/posts/entries"))).body.total).toBe(2);
    expect((await send(ada, "/entries/x?ref=nope")).status).toBe(404);
  });

  it("keeps edits on the branch: main, the admin on main and the public API never see them", async () => {
    const edited = await send(ada, onBranch(`/entries/${live}`), "PATCH", {
      data: { title: "Live, edited on a branch" },
    });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ status: "published", data: { title: "Live, edited on a branch" } });

    expect((await send(ada, onBranch(`/entries/${live}`))).body.data.title).toBe("Live, edited on a branch");
    expect((await send(ada, `/entries/${live}`)).body.data.title).toBe("Live");
    expect((await read(pub(`/entries/${live}`))).body.data.title).toBe("Live");
    const row = await db.prepare("select data from entries where id = ?").bind(live).first<{ data: string }>();
    expect(JSON.parse(row?.data ?? "{}")).toEqual({ title: "Live" });

    const doc = await db
      .prepare("select base_commit_id, head_commit_id from branch_docs where target_id = ?")
      .bind(live)
      .first<{ base_commit_id: string; head_commit_id: string }>();
    const mainHead = await db
      .prepare(
        "select id, sealed from commits where target_id = ? and branch_id is null order by created_at desc limit 1",
      )
      .bind(live)
      .first<{ id: string; sealed: number }>();
    expect(doc?.base_commit_id).toBe(mainHead?.id);
    expect(mainHead?.sealed).toBe(1);
  });

  it("creates, publishes and deletes on the branch without touching main", async () => {
    const created = await send(ada, onBranch("/collections/posts/entries"), "POST", {
      slug: "fresh",
      data: { title: "Fresh" },
    });
    expect(created.status).toBe(201);
    const fresh = created.body.id;
    expect((await send(ada, onBranch(`/entries/${fresh}/publish`), "POST")).body.status).toBe("published");
    expect((await send(ada, `/entries/${fresh}`)).status).toBe(404);
    expect((await read(pub(`/entries/${fresh}`))).status).toBe(404);
    expect((await db.prepare("select count(*) as n from entries where id = ?").bind(fresh).first())?.n).toBe(0);

    const branchList = await send(ada, onBranch("/collections/posts/entries"));
    expect(branchList.body.total).toBe(3);
    expect(branchList.body.data.map((entry: any) => entry.slug)).toEqual(["fresh", "live", "untouched"]);
    expect((await send(ada, "/collections/posts/entries")).body.total).toBe(2);

    expect((await send(ada, onBranch(`/entries/${untouched}`), "DELETE")).status).toBe(204);
    expect((await send(ada, onBranch(`/entries/${untouched}`))).status).toBe(404);
    expect((await send(ada, `/entries/${untouched}`)).status).toBe(200);
    expect((await read(pub(`/entries/${untouched}`))).status).toBe(200);
    expect((await send(ada, onBranch("/collections/posts/entries"))).body.data.map((entry: any) => entry.slug)).toEqual(
      ["fresh", "live"],
    );
    expect((await send(ada, onBranch("/collections"))).body.data[0]).toMatchObject({ slug: "posts", entryCount: 2 });
    expect((await send(ada, "/collections")).body.data[0]).toMatchObject({ slug: "posts", entryCount: 2 });
  });

  it("checks slugs against the branch's view", async () => {
    const clash = await send(ada, onBranch("/collections/posts/entries"), "POST", {
      slug: "live",
      data: { title: "X" },
    });
    expect(clash.status).toBe(409);
    expect((await send(ada, onBranch("/collections/posts/entries/by-slug"), "GET")).status).toBe(404);
  });

  it("reads main through for documents the branch never touched", async () => {
    const other = (await send(ada, "/collections/posts/entries", "POST", { slug: "later", data: { title: "Later" } }))
      .body.id;
    expect((await send(ada, onBranch(`/entries/${other}`))).body.data.title).toBe("Later");
    await send(ada, `/entries/${other}`, "PATCH", { data: { title: "Later, edited on main" } });
    expect((await send(ada, onBranch(`/entries/${other}`))).body.data.title).toBe("Later, edited on main");
  });

  it("changes a schema on the branch only, and validates branch entries against it", async () => {
    const changed = await send(ada, onBranch("/collections/posts"), "PATCH", {
      fields: [
        { name: "title", type: "text", required: true },
        { name: "body", type: "markdown" },
        { name: "summary", type: "text" },
      ],
    });
    expect(changed.status).toBe(200);
    expect((await send(ada, "/collections/posts")).body.fields).toHaveLength(2);
    expect((await send(ada, onBranch("/collections/posts"))).body.fields).toHaveLength(3);
    expect(
      (await send(ada, onBranch(`/entries/${live}`), "PATCH", { data: { title: "Live", summary: "Short" } })).status,
    ).toBe(200);
    expect((await send(ada, `/entries/${live}`, "PATCH", { data: { title: "Live", summary: "Short" } })).status).toBe(
      400,
    );
  });

  it("creates a collection on the branch and refuses to delete one there", async () => {
    const created = await send(ada, onBranch("/collections"), "POST", {
      slug: "authors",
      name: "Authors",
      fields: [{ name: "name", type: "text" }],
    });
    expect(created.status).toBe(201);
    expect((await send(ada, "/collections/authors")).status).toBe(404);
    const entry = await send(ada, onBranch("/collections/authors/entries"), "POST", {
      slug: "ada",
      data: { name: "Ada" },
    });
    expect(entry.status).toBe(201);
    expect((await send(ada, onBranch("/collections"))).body.data.map((c: any) => [c.slug, c.entryCount])).toEqual([
      ["authors", 1],
      ["posts", 3],
    ]);
    expect((await send(ada, onBranch("/collections/posts"), "DELETE")).status).toBe(409);
  });

  it("shows branch history on top of main's up to the copy, and keeps main's history clean", async () => {
    const onMain = (await send(ada, `/entries/${live}/commits`)).body.data.map((commit: any) => commit.op);
    expect(onMain).toEqual(["publish", "create"]);
    const branchLine = (await send(ada, onBranch(`/entries/${live}/commits`))).body.data.map(
      (commit: any) => commit.op,
    );
    expect(branchLine).toEqual(["update", "update", "publish", "create"]);
  });

  it("switches the admin's branch with a cookie", async () => {
    const switched = await ada.request(`${admin}/branch`, { method: "POST", body: { name: "draft-1" } });
    expect(switched.status).toBe(200);
    const cookie = switched.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^kladde_branch=[^;]+; Path=\/; HttpOnly; SameSite=Lax/);
    const withBranch = { cookie: `${ada.cookie}; ${cookie.split(";")[0]}` };
    expect((await send(ada, `/entries/${live}`, "GET", undefined, withBranch)).body.data.title).toBe("Live");
    expect((await send(ada, "/collections/authors", "GET", undefined, withBranch)).status).toBe(200);
    expect((await send(ada, "/branches", "GET", undefined, withBranch)).body.current).toMatchObject({
      name: "draft-1",
    });
    expect(
      (await send(bob, "/collections/authors", "GET", undefined, { cookie: `${bob.cookie}; ${cookie.split(";")[0]}` }))
        .status,
    ).toBe(404);
    const back = await ada.request(`${admin}/branch`, { method: "POST", body: { name: null } });
    expect(back.headers.get("set-cookie")).toMatch(/^kladde_branch=; .*Max-Age=0/);
    expect((await send(ada, "/branch", "POST", { name: "nope" })).status).toBe(404);
  });
});

describe("preview", () => {
  it("serves a branch through the public API only with a preview token", async () => {
    expect((await read(pub(`/entries/${live}?ref=draft-1`))).status).toBe(401);
    const created = await send(ada, "/preview-tokens", "POST", { name: "Next.js preview" });
    expect(created.status).toBe(201);
    token = created.body.token;
    expect(token).toMatch(/^kpt_/);
    expect(JSON.stringify((await send(ada, "/preview-tokens")).body)).not.toContain(token);
    const auth = { authorization: `Bearer ${token}` };

    const preview = await read(pub(`/entries/${live}?ref=draft-1`), auth);
    expect(preview.status).toBe(200);
    expect(preview.body.data).toEqual({ title: "Live", summary: "Short" });
    expect(preview.headers.get("cache-control")).toBe("private, no-store");

    const list = await read(pub("/entries?ref=draft-1"), auth);
    expect(list.body.data.map((entry: any) => entry.slug)).toEqual(["fresh", "live"]);
    expect((await read(pub("/collections/posts/entries/fresh?ref=draft-1"), auth)).status).toBe(200);
    expect((await read(pub("/entries"))).body.data.map((entry: any) => entry.slug)).toEqual(["untouched", "live"]);
    expect((await read(pub("/entries?ref=main"))).status).toBe(200);
    expect((await read(pub("/entries?ref=nope"), auth)).status).toBe(404);
    expect((await read(`/api/v1/w/${bobSlug}/entries?ref=draft-1`, auth)).status).toBe(401);
  });

  it("stops working once revoked", async () => {
    const [listed] = (await send(ada, "/preview-tokens")).body.data;
    expect((await send(ada, `/preview-tokens/${listed.id}`, "DELETE")).status).toBe(204);
    expect((await read(pub("/entries?ref=draft-1"), { authorization: `Bearer ${token}` })).status).toBe(401);
  });
});

it("deletes a branch and its overlay", async () => {
  expect((await send(ada, "/branches/draft-1", "DELETE")).status).toBe(204);
  expect((await db.prepare("select count(*) as n from branch_docs").first())?.n).toBe(0);
  expect((await send(ada, "/entries/x?ref=draft-1")).status).toBe(404);
  expect((await send(ada, `/entries/${live}`)).body.data.title).toBe("Live");
});
