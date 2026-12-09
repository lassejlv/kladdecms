import { env } from "cloudflare:test";
import { count, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { dialect } from "../src/db/dialect";
import { changeRequestEvents, changeRequests } from "../src/db/schema";
import { atomic, databaseFor } from "../src/services/db";
import { client, json, lastMailTo, sessionCookie } from "./helpers";

const crEnv: Env = { ...env, DB: env.CR_DB, IS_CLOUD_INSTANCE: "true" };
const admin = "/api/v1/admin";

type Client = ReturnType<typeof client>;
const ada = client(crEnv);
let slug = "";

const signUp = async (as: Client, email: string) => {
  await as.request("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password: "correct-horse-battery", name: "Ada" },
  });
  const { pathname, search } = new URL(lastMailTo(email).link);
  as.setCookie(sessionCookie(await as.request(`${pathname}${search}`, { auth: false })));
  await as.request("/api/v1/admin/workspace", { method: "PATCH", body: { versionControl: true } });
  return (await json(await as.request("/api/v1/me"))).workspaces[0].slug as string;
};

const send = async (path: string, method = "GET", body?: unknown) => {
  const response = await ada.request(`${admin}${path}`, { method, body });
  return { status: response.status, body: response.status === 204 ? {} : await json(response) };
};
const on = (branch: string) => (path: string) => `${path}${path.includes("?") ? "&" : "?"}ref=${branch}`;
const feature = on("feature");
const entry = async (id: string, ref?: string) => (await send(ref ? on(ref)(`/entries/${id}`) : `/entries/${id}`)).body;

let a = "";
let b = "";
let fresh = "";

beforeAll(async () => {
  slug = await signUp(ada, "ada+cr@example.com");
  await send("/collections", "POST", {
    slug: "posts",
    name: "Posts",
    fields: [
      { name: "title", type: "text", required: true },
      { name: "body", type: "markdown" },
    ],
  });
  a = (await send("/collections/posts/entries", "POST", { slug: "a", data: { title: "A", body: "Body A" } })).body.id;
  await send(`/entries/${a}/publish`, "POST");
  b = (await send("/collections/posts/entries", "POST", { slug: "b", data: { title: "B" } })).body.id;
  await send(`/entries/${b}/publish`, "POST");
  await send("/branches", "POST", { name: "feature" });
  await send(feature(`/entries/${a}`), "PATCH", { data: { title: "A from the branch", body: "Body A" } });
  fresh = (await send(feature("/collections/posts/entries"), "POST", { slug: "fresh", data: { title: "Fresh" } })).body
    .id;
  await send(feature(`/entries/${fresh}/publish`), "POST");
  await send(feature(`/entries/${b}`), "DELETE");
});

describe("change requests", () => {
  it("opens one request per branch, numbered per workspace", async () => {
    const opened = await send("/change-requests", "POST", {
      branch: "feature",
      title: "Spring copy",
      description: "Why",
    });
    expect(opened.status).toBe(201);
    expect(opened.body).toMatchObject({ number: 1, status: "open", branch: "feature", author: { name: "Ada" } });
    expect((await send("/change-requests", "POST", { branch: "feature", title: "Again" })).status).toBe(409);
    expect((await send("/change-requests", "POST", { branch: "nope", title: "X" })).status).toBe(404);
    expect((await send("/change-requests")).body.data.map((row: any) => row.number)).toEqual([1]);
  });

  it("shows each changed document with per-field changes", async () => {
    const { body } = await send("/change-requests/1");
    expect(body.unresolved).toBe(0);
    const byId = Object.fromEntries(body.docs.map((doc: any) => [doc.targetId, doc]));
    expect(byId[a]).toMatchObject({ change: "changed", collection: { slug: "posts" } });
    expect(byId[a].fields.find((field: any) => field.name === "title")).toMatchObject({
      status: "theirs",
      ours: "A",
      theirs: "A from the branch",
    });
    expect(byId[fresh]).toMatchObject({ change: "added", result: { slug: "fresh", status: "published" } });
    expect(byId[b]).toMatchObject({ change: "deleted" });
  });

  it("merges non-conflicting changes on both sides field by field", async () => {
    await send(`/entries/${a}`, "PATCH", { data: { title: "A", body: "Body A, edited on main" } });
    const { body } = await send("/change-requests/1");
    const doc = body.docs.find((item: any) => item.targetId === a);
    expect(doc.result.data).toEqual({ title: "A from the branch", body: "Body A, edited on main" });
    expect(body.unresolved).toBe(0);
  });

  it("refuses to merge a conflict until it is resolved", async () => {
    await send(`/entries/${a}`, "PATCH", { data: { title: "A from main", body: "Body A, edited on main" } });
    const { body } = await send("/change-requests/1");
    const title = body.docs
      .find((item: any) => item.targetId === a)
      .fields.find((field: any) => field.name === "title");
    expect(title).toMatchObject({ status: "conflict", base: "A", ours: "A from main", theirs: "A from the branch" });
    expect(body.unresolved).toBe(1);
    const refused = await send("/change-requests/1/merge", "POST", {});
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe("Resolve 1 conflict before merging");
    expect((await entry(a)).data.title).toBe("A from main");
  });

  it("comments and approves, one approval per person", async () => {
    expect((await send("/change-requests/1/comments", "POST", { body: "Looks good" })).status).toBe(204);
    await send("/change-requests/1/approve", "POST");
    await send("/change-requests/1/approve", "POST");
    const { body } = await send("/change-requests/1");
    expect(body.events.map((event: any) => event.kind)).toEqual(["comment", "approve"]);
    expect(body.approvals).toEqual([expect.objectContaining({ name: "Ada" })]);
  });

  it("merges with resolutions in one batch, and the public API serves the result", async () => {
    const merged = await send("/change-requests/1/merge", "POST", {
      resolutions: { [`entry:${a}`]: { title: { value: "A, settled" } } },
    });
    expect(merged.status).toBe(200);
    expect(merged.body).toMatchObject({ status: "merged", mergedBy: { name: "Ada" } });
    expect(merged.body.docs.map((doc: any) => doc.change).sort()).toEqual(["added", "changed", "deleted"]);

    expect((await entry(a)).data).toEqual({ title: "A, settled", body: "Body A, edited on main" });
    expect((await send(`/entries/${b}`)).status).toBe(404);
    expect(await entry(fresh)).toMatchObject({ status: "published", slug: "fresh" });
    const listed = await json(await ada.request(`/api/v1/w/${slug}/entries`, { auth: false }));
    expect(listed.data.map((row: any) => [row.slug, row.data.title]).sort()).toEqual([
      ["a", "A, settled"],
      ["fresh", "Fresh"],
    ]);

    const [latest] = (await send(`/entries/${a}/commits`)).body.data;
    expect(latest).toMatchObject({ op: "merge", message: "#1 Spring copy" });
    expect((await send("/branches")).body.data).toEqual([]);
    expect((await send("/change-requests?status=merged")).body.data).toHaveLength(1);
    expect((await send("/change-requests/1/merge", "POST", {})).status).toBe(409);
  });

  it("settles a delete on one side and a change on the other as one decision", async () => {
    const d = (await send("/collections/posts/entries", "POST", { slug: "d", data: { title: "D" } })).body.id;
    await send("/branches", "POST", { name: "cleanup" });
    await send(on("cleanup")(`/entries/${d}`), "DELETE");
    await send(`/entries/${d}`, "PATCH", { data: { title: "D, edited on main" } });
    await send("/change-requests", "POST", { branch: "cleanup", title: "Remove D" });
    const { body } = await send("/change-requests/2");
    expect(body.docs[0]).toMatchObject({ targetId: d, docConflict: "changed-on-main", unresolved: 1 });
    const merged = await send("/change-requests/2/merge", "POST", {
      resolutions: { [`entry:${d}`]: { "*": { pick: "theirs" } } },
    });
    expect(merged.status).toBe(200);
    expect((await send(`/entries/${d}`)).status).toBe(404);
  });

  it("applies a schema change before the entries that need it", async () => {
    await send("/branches", "POST", { name: "schema" });
    await send(on("schema")("/collections/posts"), "PATCH", {
      fields: [
        { name: "title", type: "text", required: true },
        { name: "body", type: "markdown" },
        { name: "summary", type: "text" },
      ],
    });
    await send(on("schema")(`/entries/${a}`), "PATCH", {
      data: { title: "A, settled", body: "Body A, edited on main", summary: "Short" },
    });
    await send("/change-requests", "POST", { branch: "schema", title: "Add summaries" });
    const merged = await send("/change-requests/3/merge", "POST", {});
    expect(merged.status).toBe(200);
    expect((await send("/collections/posts")).body.fields.map((field: any) => field.name)).toEqual([
      "title",
      "body",
      "summary",
    ]);
    expect((await entry(a)).data).toEqual({ title: "A, settled", body: "Body A, edited on main", summary: "Short" });
  });

  it("closes and reopens", async () => {
    await send("/branches", "POST", { name: "idea" });
    await send("/change-requests", "POST", { branch: "idea", title: "Maybe" });
    expect((await send("/change-requests/4/close", "POST")).status).toBe(204);
    expect((await send("/change-requests?status=closed")).body.data[0]).toMatchObject({ number: 4 });
    expect((await send("/change-requests/4/merge", "POST", {})).status).toBe(409);
    expect((await send("/change-requests/4/reopen", "POST")).status).toBe(204);
    expect((await send("/change-requests/4")).body.status).toBe("open");
  });
});

it("rolls the whole atomic unit back when a merge guard fails, which is what makes merges atomic", async () => {
  const database = databaseFor({ DB: env.CR_DB });
  const events = async () => (await database.select({ n: count() }).from(changeRequestEvents))[0]?.n;
  const before = await events();
  const [request] = await database.select({ id: changeRequests.id }).from(changeRequests).limit(1);
  const failed = await atomic(database, (d) => [
    d.insert(changeRequestEvents).values({ id: "x", changeRequestId: request?.id ?? "", kind: "comment" }),
    d
      .select({ ok: dialect.abortUnless(sql`1 = 2`, "main moved") })
      .from(changeRequests)
      .limit(1),
  ]).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(dialect.isAbort(failed)).toBe(true);
  expect(await events()).toBe(before);
  const passing = database
    .select({ ok: dialect.abortUnless(sql`1 = 1`, "main moved") })
    .from(changeRequests)
    .limit(1);
  expect(await passing).toHaveLength(1);
});
