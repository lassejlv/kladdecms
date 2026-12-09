import { applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { type DiffPart, diffLines, diffTokens, diffWords } from "../src/domain/diff";
import { onPostgres, raw } from "./db";
import { client, json, lastMailTo, sessionCookie } from "./helpers";

const historyEnv: Env = { ...env, DB: env.HISTORY_DB, IS_CLOUD_INSTANCE: "true" };
const admin = "/api/v1/admin";
const password = "correct-horse-battery";
const db = raw(env.HISTORY_DB);

type Client = ReturnType<typeof client>;

const signUp = async (as: Client, email: string, name: string) => {
  await as.request("/api/auth/sign-up/email", { method: "POST", body: { email, password, name } });
  const { pathname, search } = new URL(lastMailTo(email).link);
  as.setCookie(sessionCookie(await as.request(`${pathname}${search}`, { auth: false })));
  await as.request("/api/v1/admin/workspace", { method: "PATCH", body: { versionControl: true } });
  const me = await json(await as.request("/api/v1/me"));
  return { slug: me.workspaces[0].slug as string, userId: me.user.id as string };
};

const ada = client(historyEnv);
const bob = client(historyEnv);
let adaId = "";

const send = async (as: Client, path: string, method = "GET", body?: unknown) => {
  const response = await as.request(`${admin}${path}`, { method, body });
  return { status: response.status, body: response.status === 204 ? {} : await json(response) };
};

const commitsOf = async (path: string, query = "") => (await send(ada, `${path}/commits${query}`)).body;

/** Moves a commit's creation into the past, as if the author had paused. */
const age = (id: string, ms: number) =>
  db
    .prepare(
      onPostgres
        ? "update commits set created_at = created_at - (?::bigint * interval '1 millisecond') where id = ?"
        : "update commits set created_at = created_at - ? where id = ?",
    )
    .bind(ms, id)
    .run();

beforeAll(async () => {
  adaId = (await signUp(ada, "ada+history@example.com", "Ada")).userId;
  await signUp(bob, "bob+history@example.com", "Bob");
  const created = await send(ada, "/collections", "POST", {
    slug: "posts",
    name: "Posts",
    fields: [
      { name: "title", type: "text", required: true },
      { name: "body", type: "markdown" },
    ],
  });
  expect(created.status).toBe(201);
});

describe("collection history", () => {
  it("records the create, each schema save and a restore", async () => {
    const first = await commitsOf("/collections/posts");
    expect(first.data).toHaveLength(1);
    expect(first.data[0]).toMatchObject({ op: "create", kind: "collection", author: { id: adaId, name: "Ada" } });

    const saved = await send(ada, "/collections/posts", "PATCH", {
      name: "Blog posts",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "body", type: "markdown" },
        { name: "summary", type: "text" },
      ],
      message: "Add summary",
    });
    expect(saved.status).toBe(200);
    const second = await commitsOf("/collections/posts");
    expect(second.data.map((commit: any) => commit.op)).toEqual(["update", "create"]);
    expect(second.data[0]).toMatchObject({
      message: "Add summary",
      fields: ["name", "summary"],
      parentId: first.data[0].id,
    });

    const restored = await send(ada, "/collections/posts/restore", "POST", { commit: first.data[0].id });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ name: "Posts", fields: [{ name: "title" }, { name: "body" }] });
    const third = await commitsOf("/collections/posts");
    expect(third.data[0]).toMatchObject({ op: "restore", sourceId: first.data[0].id, fields: ["name", "summary"] });
  });

  it("does not record a save that changes nothing", async () => {
    const before = (await commitsOf("/collections/posts")).data.length;
    await send(ada, "/collections/posts", "PATCH", { name: "Posts" });
    expect((await commitsOf("/collections/posts")).data).toHaveLength(before);
  });
});

describe("entry history", () => {
  let id = "";
  const entry = () => `/entries/${id}`;

  it("records the create", async () => {
    const created = await send(ada, "/collections/posts/entries", "POST", {
      slug: "hello",
      data: { title: "Hello" },
    });
    expect(created.status).toBe(201);
    id = created.body.id;
    const { data } = await commitsOf(entry());
    expect(data).toEqual([
      expect.objectContaining({ op: "create", kind: "entry", targetId: id, parentId: null, fields: [] }),
    ]);
  });

  it("folds autosaves within two minutes into one working commit", async () => {
    await send(ada, entry(), "PATCH", { data: { title: "Hello there" } });
    await send(ada, entry(), "PATCH", { data: { title: "Hello there", body: "First words" } });
    const { data } = await commitsOf(entry());
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ op: "create", fields: ["title", "body"] });
    const commit = await send(ada, `/commits/${data[0].id}`);
    expect(commit.body.snapshot).toEqual({
      slug: "hello",
      status: "draft",
      publishedAt: null,
      data: { title: "Hello there", body: "First words" },
    });
  });

  it("starts a new commit after the window, for another author and after a message", async () => {
    const [working] = (await commitsOf(entry())).data;
    await age(working.id, 3 * 60 * 1000);
    await send(ada, entry(), "PATCH", { data: { title: "Hello again", body: "First words" } });
    let { data } = await commitsOf(entry());
    expect(data.map((commit: any) => commit.op)).toEqual(["update", "create"]);
    expect(data[0]).toMatchObject({ parentId: working.id, fields: ["title"] });

    await db.prepare("update commits set author_id = null where id = ?").bind(data[0].id).run();
    await send(ada, entry(), "PATCH", { data: { title: "Hello, world", body: "First words" } });
    ({ data } = await commitsOf(entry()));
    expect(data).toHaveLength(3);

    await send(ada, entry(), "PATCH", { data: { title: "Hello, world", body: "Second words" }, message: "Body" });
    await send(ada, entry(), "PATCH", { data: { title: "Hello, world", body: "Third words" } });
    ({ data } = await commitsOf(entry()));
    expect(data.slice(0, 2).map((commit: any) => [commit.op, commit.message])).toEqual([
      ["update", null],
      ["update", "Body"],
    ]);
  });

  it("does not record an update that changes nothing", async () => {
    const before = (await commitsOf(entry())).data.length;
    await send(ada, entry(), "PATCH", { data: { title: "Hello, world", body: "Third words" } });
    expect((await commitsOf(entry())).data).toHaveLength(before);
  });

  it("records publish and unpublish, and never folds an update of a published entry", async () => {
    expect((await send(ada, `${entry()}/publish`, "POST")).status).toBe(200);
    await send(ada, entry(), "PATCH", { data: { title: "Live 1", body: "Third words" } });
    await send(ada, entry(), "PATCH", { data: { title: "Live 2", body: "Third words" } });
    expect((await send(ada, `${entry()}/publish`, "POST")).body.status).toBe("published");
    let { data } = await commitsOf(entry());
    expect(data.slice(0, 3).map((commit: any) => commit.op)).toEqual(["update", "update", "publish"]);
    expect((await send(ada, `${entry()}/unpublish`, "POST")).status).toBe(200);
    ({ data } = await commitsOf(entry()));
    expect(data[0]).toMatchObject({ op: "unpublish", fields: [] });
  });

  it("pages through history", async () => {
    const first = await commitsOf(entry(), "?limit=2");
    expect(first.data).toHaveLength(2);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await commitsOf(entry(), `?limit=2&cursor=${first.nextCursor}`);
    expect(second.data[0].id).not.toBe(first.data[1].id);
    const all = await commitsOf(entry(), "?limit=100");
    expect(all.data.map((commit: any) => commit.id).slice(0, 4)).toEqual(
      [...first.data, ...second.data].map((commit: any) => commit.id),
    );
  });

  it("restores an earlier version as a new commit and keeps the publish state", async () => {
    await send(ada, `${entry()}/publish`, "POST");
    const all = (await commitsOf(entry(), "?limit=100")).data;
    const oldest = all.at(-1);
    const restored = await send(ada, `${entry()}/restore`, "POST", { commit: oldest.id });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({
      status: "published",
      data: { title: "Hello there", body: "First words" },
    });
    const [latest] = (await commitsOf(entry())).data;
    expect(latest).toMatchObject({ op: "restore", sourceId: oldest.id, fields: ["title", "body"] });
    const publicEntry = await ada.request(
      `/api/v1/w/${(await json(await ada.request("/api/v1/me"))).workspaces[0].slug}/entries/${id}`,
    );
    expect((await json(publicEntry)).data).toEqual({ title: "Hello there", body: "First words" });
  });

  it("drops fields the schema no longer has when restoring", async () => {
    await send(ada, "/collections/posts", "PATCH", { fields: [{ name: "title", type: "text", required: true }] });
    const oldest = (await commitsOf(entry(), "?limit=100")).data.at(-1);
    const restored = await send(ada, `${entry()}/restore`, "POST", { commit: oldest.id });
    expect(restored.status).toBe(200);
    expect(restored.body.data).toEqual({ title: "Hello there" });
  });

  it("refuses a commit of another document or workspace", async () => {
    const collectionCommit = (await commitsOf("/collections/posts")).data[0];
    expect((await send(ada, `${entry()}/restore`, "POST", { commit: collectionCommit.id })).status).toBe(404);
    const [own] = (await commitsOf(entry())).data;
    expect((await send(bob, `/commits/${own.id}`)).status).toBe(404);
    expect((await send(bob, `${entry()}/commits`)).status).toBe(404);
  });

  it("keeps history after a delete, ending in a delete commit", async () => {
    expect((await send(ada, entry(), "DELETE")).status).toBe(204);
    const rows = await db
      .prepare("select op from commits where target_id = ? order by created_at desc limit 1")
      .bind(id)
      .first();
    expect(rows).toEqual({ op: "delete" });
  });
});

// D1 migrations: the Postgres baseline starts after them.
it.skipIf(onPostgres)("backfills one commit per existing collection and entry", async () => {
  const target = env.HISTORY_BACKFILL_DB;
  const migrations = env.TEST_MIGRATIONS;
  const index = migrations.findIndex((migration) => migration.name.startsWith("0007"));
  await applyD1Migrations(target, migrations.slice(0, index));
  const now = 1_765_000_000_123;
  await target.batch([
    target.prepare("insert into organization (id, name, slug, created_at) values ('w1', 'W', 'w', ?)").bind(now),
    target
      .prepare(
        "insert into collections (id, organization_id, slug, name, fields, updated_at) values (?, ?, ?, ?, ?, ?)",
      )
      .bind("c1", "w1", "posts", "Posts", JSON.stringify([{ name: "title", type: "text" }]), now),
    target
      .prepare(
        "insert into entries (id, organization_id, collection_id, slug, data, status, published_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind("e1", "w1", "c1", "hello", JSON.stringify({ title: "Hi" }), "published", now, now),
  ]);
  await applyD1Migrations(target, migrations);
  const { results } = await target
    .prepare("select kind, target_id, collection_id, op, author_id, snapshot, created_at from commits order by kind")
    .all();
  expect(results.map((row) => ({ ...row, snapshot: JSON.parse(row.snapshot as string) }))).toEqual([
    {
      kind: "collection",
      target_id: "c1",
      collection_id: null,
      op: "create",
      author_id: null,
      snapshot: { slug: "posts", name: "Posts", fields: [{ name: "title", type: "text" }] },
      created_at: now,
    },
    {
      kind: "entry",
      target_id: "e1",
      collection_id: "c1",
      op: "create",
      author_id: null,
      snapshot: { slug: "hello", status: "published", publishedAt: new Date(now).toISOString(), data: { title: "Hi" } },
      created_at: now,
    },
  ]);
});

describe("diff", () => {
  const rebuild = (parts: ReadonlyArray<DiffPart>, skip: DiffPart["type"]) =>
    parts
      .filter((part) => part.type !== skip)
      .map((part) => part.value)
      .join("");

  it("diffs words and lines into runs that rebuild both sides", () => {
    expect(diffWords("The quick brown fox", "The slow brown dog!")).toEqual([
      { type: "equal", value: "The " },
      { type: "delete", value: "quick" },
      { type: "insert", value: "slow" },
      { type: "equal", value: " brown " },
      { type: "delete", value: "fox" },
      { type: "insert", value: "dog!" },
    ]);
    const a = "# Title\n\nFirst paragraph.\nSecond line.\n";
    const b = "# Title\n\nFirst paragraph, edited.\nSecond line.\nThird.";
    const parts = diffLines(a, b);
    expect(rebuild(parts, "insert")).toBe(a);
    expect(rebuild(parts, "delete")).toBe(b);
    expect(parts.filter((part) => part.type !== "equal")).toEqual([
      { type: "delete", value: "First paragraph.\n" },
      { type: "insert", value: "First paragraph, edited.\n" },
      { type: "insert", value: "Third." },
    ]);
  });

  it("falls back to replace-all past the edit limit", () => {
    expect(diffTokens(["a", "b"], ["c", "d"], 1)).toEqual([
      { type: "delete", value: "ab" },
      { type: "insert", value: "cd" },
    ]);
  });
});
