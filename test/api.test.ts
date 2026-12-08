import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app as api } from "../src/api/app";
import { lastMailTo } from "./helpers";

const origin = "http://localhost:5173";
let cookie = "";

const request = (path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}) =>
  api.request(
    path,
    {
      method: init.method ?? "GET",
      headers: {
        origin,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...(init.auth === false || !cookie ? {} : { cookie }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    },
    env,
  );

const json = async (response: Response) => (await response.json()) as Record<string, any>;

const admin = "/api/v1/admin";
let workspaceSlug = "";
const pub = () => `/api/v1/w/${workspaceSlug}`;
const signUp = (email: string) =>
  request("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password: "correct-horse-battery", name: "Admin" },
  });

describe("sign-up", () => {
  it("reports a self-hosted instance with sign-up open until the admin exists", async () => {
    expect(await json(await request("/api/v1/instance"))).toEqual({ cloud: false, signupOpen: true });
  });

  it("only lets ADMIN_EMAIL sign up", async () => {
    const intruder = await signUp("intruder@example.com");
    expect(intruder.status).toBe(403);
    expect(await json(intruder)).toMatchObject({ message: "Sign-up is restricted to the configured admin email" });

    const response = await signUp("ADMIN@example.com");
    expect(response.status).toBe(200);
    cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toMatch(/session_token=/);
  });

  it("closes sign-up once the admin exists", async () => {
    expect((await signUp("intruder@example.com")).status).toBe(403);
    expect((await signUp("admin@example.com")).status).not.toBe(200);
    expect(await json(await request("/api/v1/instance"))).toEqual({ cloud: false, signupOpen: false });
  });
});

describe("auth", () => {
  it("rejects admin routes without a session", async () => {
    const response = await request(`${admin}/collections`, { auth: false });
    expect(response.status).toBe(401);
    expect(await json(response)).toEqual({
      error: { code: "unauthorized", message: "Sign in to use the admin API" },
    });
  });

  it("returns the signed-in admin", async () => {
    const response = await request("/api/v1/me");
    expect(response.status).toBe(200);
    const me = await json(response);
    expect(me).toMatchObject({
      user: { email: "admin@example.com", isInstanceAdmin: true },
      workspaces: [{ role: "owner" }],
    });
    expect(me.activeWorkspaceId).toBe(me.workspaces[0].id);
    workspaceSlug = me.workspaces[0].slug;
    expect(workspaceSlug).toMatch(/^admin/);
  });

  it("rejects a wrong password", async () => {
    const response = await request("/api/auth/sign-in/email", {
      method: "POST",
      auth: false,
      body: { email: "admin@example.com", password: "wrong-password" },
    });
    expect(response.status).toBe(401);
  });
});

describe("validation", () => {
  it("rejects invalid field definitions with issue paths", async () => {
    const response = await request(`${admin}/collections`, {
      method: "POST",
      body: {
        slug: "Not A Slug",
        name: "Posts",
        fields: [
          { name: "title", type: "text" },
          { name: "body", type: "colour" },
        ],
      },
    });
    expect(response.status).toBe(400);
    const body = await json(response);
    expect(body.error.code).toBe("validation_failed");
    expect(body.error.issues).toEqual([
      { path: "body.slug", message: "Expected a lowercase slug like my-post" },
      {
        path: "body.fields.1",
        message: "Expected a field with type text, markdown, number, boolean, date, reference, slug or media",
      },
    ]);
  });

  it("rejects duplicate field names", async () => {
    const response = await request(`${admin}/collections`, {
      method: "POST",
      body: {
        slug: "dupes",
        name: "Dupes",
        fields: [
          { name: "title", type: "text" },
          { name: "title", type: "markdown" },
        ],
      },
    });
    expect(response.status).toBe(400);
    expect((await json(response)).error.issues).toEqual([
      { path: "body.fields", message: "Field names must be unique" },
    ]);
  });

  it("rejects a non-JSON body", async () => {
    const response = await api.request(
      `${admin}/collections`,
      { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{" },
      env,
    );
    expect(response.status).toBe(400);
    expect((await json(response)).error.issues).toEqual([{ path: "body", message: "Expected a JSON request body" }]);
  });

  it("answers unknown routes with the JSON error shape", async () => {
    const response = await request("/api/v1/nope");
    expect(response.status).toBe(404);
    expect((await json(response)).error.code).toBe("not_found");
  });
});

describe("collections and entries", () => {
  let postId = "";

  it("creates collections and rejects a duplicate slug", async () => {
    const authors = await request(`${admin}/collections`, {
      method: "POST",
      body: { slug: "authors", name: "Authors", fields: [{ name: "name", type: "text", required: true }] },
    });
    expect(authors.status).toBe(201);

    const posts = await request(`${admin}/collections`, {
      method: "POST",
      body: {
        slug: "posts",
        name: "Posts",
        fields: [
          { name: "title", type: "text", required: true, maxLength: 80 },
          { name: "body", type: "markdown" },
          { name: "rating", type: "number", integer: true, min: 1, max: 5 },
          { name: "featured", type: "boolean" },
          { name: "date", type: "date" },
          { name: "author", type: "reference", collection: "authors" },
          { name: "handle", type: "slug" },
        ],
      },
    });
    expect(posts.status).toBe(201);
    expect((await json(posts)).fields).toHaveLength(7);

    const duplicate = await request(`${admin}/collections`, {
      method: "POST",
      body: { slug: "posts", name: "Posts again", fields: [] },
    });
    expect(duplicate.status).toBe(409);
    expect((await json(duplicate)).error.code).toBe("conflict");
  });

  it("validates entry data against the collection fields", async () => {
    const response = await request(`${admin}/collections/posts/entries`, {
      method: "POST",
      body: { slug: "bad", data: { rating: 9, featured: "yes", date: "yesterday", extra: 1 } },
    });
    expect(response.status).toBe(400);
    const paths = (await json(response)).error.issues.map((issue: { path: string }) => issue.path);
    expect(paths).toEqual(
      expect.arrayContaining(["data.title", "data.rating", "data.featured", "data.date", "data.extra"]),
    );
  });

  it("rejects blank required text, markdown and slug fields", async () => {
    expect(
      (
        await request(`${admin}/collections`, {
          method: "POST",
          body: {
            slug: "notes",
            name: "Notes",
            fields: [
              { name: "title", type: "text", required: true },
              { name: "body", type: "markdown", required: true },
              { name: "handle", type: "slug", required: true },
              { name: "subtitle", type: "text" },
            ],
          },
        })
      ).status,
    ).toBe(201);
    const response = await request(`${admin}/collections/notes/entries`, {
      method: "POST",
      body: { slug: "blank", data: { title: "", body: "  \n ", handle: " ", subtitle: "" } },
    });
    expect(response.status).toBe(400);
    expect((await json(response)).error.issues).toEqual([
      { path: "data.title", message: "Required: enter a value" },
      { path: "data.body", message: "Required: enter a value" },
      { path: "data.handle", message: "Required: enter a value" },
    ]);
    expect((await request(`${admin}/collections/notes`, { method: "DELETE" })).status).toBe(204);
  });

  it("rejects a reference to a missing entry", async () => {
    const response = await request(`${admin}/collections/posts/entries`, {
      method: "POST",
      body: { slug: "dangling", data: { title: "Dangling", author: "missing-id" } },
    });
    expect(response.status).toBe(400);
    expect((await json(response)).error.issues).toEqual([
      { path: "data.author", message: 'Expected the id of an entry in collection "authors"' },
    ]);
  });

  it("creates a draft that the public API does not show", async () => {
    const author = await json(
      await request(`${admin}/collections/authors/entries`, {
        method: "POST",
        body: { slug: "ada", data: { name: "Ada" } },
      }),
    );
    const response = await request(`${admin}/collections/posts/entries`, {
      method: "POST",
      body: {
        slug: "hello-world",
        data: { title: "Hello", body: "# Hi", rating: 5, featured: true, date: "2026-12-08", author: author.id },
      },
    });
    expect(response.status).toBe(201);
    const entry = await json(response);
    expect(entry).toMatchObject({ collection: "posts", slug: "hello-world", status: "draft", publishedAt: null });
    postId = entry.id;

    expect((await request(`${pub()}/entries/${postId}`, { auth: false })).status).toBe(404);
    expect((await request(`${pub()}/collections/posts/entries/hello-world`, { auth: false })).status).toBe(404);
  });

  it("rejects a duplicate entry slug in the same collection", async () => {
    const response = await request(`${admin}/collections/posts/entries`, {
      method: "POST",
      body: { slug: "hello-world", data: { title: "Again" } },
    });
    expect(response.status).toBe(409);
  });

  it("publishes and unpublishes", async () => {
    const published = await request(`${admin}/entries/${postId}/publish`, { method: "POST" });
    expect(published.status).toBe(200);
    const entry = await json(published);
    expect(entry.status).toBe("published");
    expect(entry.publishedAt).toEqual(expect.any(String));

    const again = await json(await request(`${admin}/entries/${postId}/publish`, { method: "POST" }));
    expect(again.publishedAt).toBe(entry.publishedAt);

    const byId = await request(`${pub()}/entries/${postId}`, { auth: false });
    expect(byId.status).toBe(200);
    expect(byId.headers.get("cache-control")).toContain("public");
    expect((await json(byId)).data.title).toBe("Hello");

    const bySlug = await request(`${pub()}/collections/posts/entries/hello-world`, { auth: false });
    expect((await json(bySlug)).id).toBe(postId);

    const unpublished = await json(await request(`${admin}/entries/${postId}/unpublish`, { method: "POST" }));
    expect(unpublished).toMatchObject({ status: "draft", publishedAt: null });
    expect((await request(`${pub()}/entries/${postId}`, { auth: false })).status).toBe(404);
  });

  it("updates an entry and keeps validating", async () => {
    const updated = await request(`${admin}/entries/${postId}`, {
      method: "PATCH",
      body: { data: { title: "Hello again" } },
    });
    expect(updated.status).toBe(200);
    expect((await json(updated)).data).toEqual({ title: "Hello again" });

    const invalid = await request(`${admin}/entries/${postId}`, { method: "PATCH", body: { data: { title: 1 } } });
    expect(invalid.status).toBe(400);
  });

  it("paginates published entries with a cursor and filters by collection", async () => {
    for (const slug of ["one", "two", "three"]) {
      const entry = await json(
        await request(`${admin}/collections/posts/entries`, { method: "POST", body: { slug, data: { title: slug } } }),
      );
      await request(`${admin}/entries/${entry.id}/publish`, { method: "POST" });
    }

    const first = await json(await request(`${pub()}/entries?collection=posts&limit=2`, { auth: false }));
    expect(first.data.map((entry: { slug: string }) => entry.slug)).toEqual(["three", "two"]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await json(
      await request(`${pub()}/entries?collection=posts&limit=2&cursor=${first.nextCursor}`, { auth: false }),
    );
    expect(second.data.map((entry: { slug: string }) => entry.slug)).toEqual(["one"]);
    expect(second.nextCursor).toBeNull();

    const authors = await json(await request(`${pub()}/entries?collection=authors`, { auth: false }));
    expect(authors.data).toEqual([]);

    expect((await request(`${pub()}/entries?limit=0`, { auth: false })).status).toBe(400);
    expect((await request(`${pub()}/entries?cursor=!!`, { auth: false })).status).toBe(400);
  });

  it("lists entries for admins including drafts", async () => {
    const all = await json(await request(`${admin}/collections/posts/entries`));
    expect(all.data).toHaveLength(4);
    const drafts = await json(await request(`${admin}/collections/posts/entries?status=draft`));
    expect(drafts.data.map((entry: { slug: string }) => entry.slug)).toEqual(["hello-world"]);
    expect([all.total, drafts.total]).toEqual([4, 1]);
    const collections = (await json(await request(`${admin}/collections`))).data;
    expect(collections.find((collection: { slug: string }) => collection.slug === "posts")?.entryCount).toBe(4);
    expect((await request(`${admin}/collections/missing/entries`)).status).toBe(404);
  });

  it("deletes an entry and cascades collection deletes", async () => {
    expect((await request(`${admin}/entries/${postId}`, { method: "DELETE" })).status).toBe(204);
    expect((await request(`${admin}/entries/${postId}`)).status).toBe(404);

    expect((await request(`${admin}/collections/posts`, { method: "DELETE" })).status).toBe(204);
    const remaining = await json(await request(`${pub()}/entries?collection=posts`, { auth: false }));
    expect(remaining.data).toEqual([]);
  });
});

describe("password reset (self-hosted)", () => {
  it("emails a reset link and accepts the new password", async () => {
    const requested = await request("/api/auth/request-password-reset", {
      method: "POST",
      auth: false,
      body: { email: "admin@example.com", redirectTo: "/reset-password" },
    });
    expect(requested.status).toBe(200);
    const mail = lastMailTo("admin@example.com");
    expect(mail.subject).toBe("Reset your kladde password");
    expect(mail.link.startsWith("http://localhost:5173/api/auth/reset-password/")).toBe(true);

    const token = new URL(mail.link).pathname.split("/").at(-1);
    const reset = await request("/api/auth/reset-password", {
      method: "POST",
      auth: false,
      body: { token, newPassword: "another-long-password" },
    });
    expect(reset.status).toBe(200);
    const signIn = await request("/api/auth/sign-in/email", {
      method: "POST",
      auth: false,
      body: { email: "admin@example.com", password: "another-long-password" },
    });
    expect(signIn.status).toBe(200);
  });
});
