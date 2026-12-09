import { applyD1Migrations, env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { raw } from "./db";
import { client, json, sessionCookie } from "./helpers";

const projectsEnv: Env = { ...env, DB: env.PROJECTS_DB, IS_CLOUD_INSTANCE: "false" };
const admin = "/api/v1/admin";
const owner = client(projectsEnv);
const writer = client(projectsEnv);
let workspace = "";

const send = async (as: ReturnType<typeof client>, path: string, method = "GET", body?: unknown) => {
  const response = await as.request(path.startsWith("/api") ? path : `${admin}${path}`, { method, body });
  return { status: response.status, body: response.status === 204 ? null : await json(response), response };
};
const slugs = async (path: string) => {
  const { status, body } = await send(client(projectsEnv), path);
  expect(status).toBe(200);
  return ((body?.data ?? []) as Array<{ slug: string }>).map((entry) => entry.slug);
};
const posts = { slug: "posts", name: "Posts", fields: [{ name: "title", type: "text", required: true }] };
const publish = async (as: ReturnType<typeof client>, project: string, slug: string) => {
  const created = await send(as, `/collections/posts/entries?project=${project}`, "POST", {
    slug,
    data: { title: slug },
  });
  expect(created.status).toBe(201);
  expect((await send(as, `/entries/${created.body?.id}/publish?project=${project}`, "POST")).status).toBe(200);
  return created.body?.id as string;
};

describe.skipIf(env.DB_DRIVER === "postgres")("projects migration on D1", () => {
  it("puts every workspace's collections in a new default project and keeps every row", async () => {
    const db = env.PROJECTS_MIGRATION_DB;
    const index = env.TEST_MIGRATIONS.findIndex((migration) => migration.name.startsWith("0014_"));
    expect(index).toBeGreaterThan(0);
    await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));
    const now = Date.now();
    await db.batch([
      db
        .prepare(
          "insert into organization (id, name, slug, created_at) values ('w1', 'One', 'one', ?), ('w2', 'Two', 'two', ?)",
        )
        .bind(now, now),
      db.prepare(
        "insert into collections (id, organization_id, slug, name, fields) values ('c1', 'w1', 'posts', 'Posts', '[]'), ('c2', 'w1', 'pages', 'Pages', '[]'), ('c3', 'w2', 'posts', 'Posts', '[]')",
      ),
      db.prepare(
        "insert into entries (id, organization_id, collection_id, slug, data, status) values ('e1', 'w1', 'c1', 'hello', '{}', 'published'), ('e2', 'w1', 'c2', 'about', '{}', 'draft'), ('e3', 'w2', 'c3', 'hello', '{}', 'published')",
      ),
      db.prepare(
        "insert into media (id, organization_id, key, filename, mime, size) values ('m1', 'w1', 'w/w1/m1/a.png', 'a.png', 'image/png', 1)",
      ),
      db.prepare(
        "insert into custom_domains (id, organization_id, hostname, status, records, errors) values ('d1', 'w1', 'content.example.com', 'active', '[]', '[]')",
      ),
    ]);

    await applyD1Migrations(db, env.TEST_MIGRATIONS);

    expect(
      (await db.prepare("select organization_id, slug, name, is_default from projects order by organization_id").all())
        .results,
    ).toEqual([
      { organization_id: "w1", slug: "default", name: "Default", is_default: 1 },
      { organization_id: "w2", slug: "default", name: "Default", is_default: 1 },
    ]);
    expect(
      await db
        .prepare(
          "select count(*) as n from collections c join projects p on p.id = c.project_id where p.organization_id = c.organization_id and p.is_default = 1",
        )
        .first(),
    ).toEqual({ n: 3 });
    expect(await db.prepare("select count(*) as n from entries").first()).toEqual({ n: 3 });
    expect(await db.prepare("select count(*) as n from media where project_id is not null").first()).toEqual({ n: 1 });
    expect(await db.prepare("select project_id from custom_domains").first()).toEqual({ project_id: null });

    const entriesSql = await db
      .prepare("select sql from sqlite_master where type = 'table' and name = 'entries'")
      .first<{ sql: string }>();
    expect(entriesSql?.sql).toMatch(/REFERENCES ["`]collections["`]/);
    expect(entriesSql?.sql).not.toContain("__new_");
    // Deleting a project cascades to its collections and their entries; media and domains only lose the link.
    await db.prepare("delete from projects where organization_id = 'w1'").run();
    expect(await db.prepare("select count(*) as n from entries").first()).toEqual({ n: 1 });
    expect(await db.prepare("select count(*) as n from media where project_id is null").first()).toEqual({ n: 1 });
    expect(await db.prepare("select count(*) as n from custom_domains").first()).toEqual({ n: 1 });
  });
});

describe("projects", () => {
  it("gives a new workspace a default project, and the old public paths serve it", async () => {
    const signedUp = await owner.request("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: "admin@example.com", password: "correct-horse-battery", name: "Owner" },
    });
    expect(signedUp.status).toBe(200);
    owner.setCookie(sessionCookie(signedUp));
    workspace = (await json(await owner.request("/api/v1/me"))).workspaces[0].slug;

    const listed = await send(owner, "/projects");
    expect(listed.body?.data).toMatchObject([
      { slug: "default", name: "Default", isDefault: true, collectionCount: 0, entryCount: 0 },
    ]);
    expect(listed.body?.current).toMatchObject({ slug: "default" });

    expect((await send(owner, "/collections", "POST", posts)).status).toBe(201);
    await publish(owner, "default", "hello");
    expect(await slugs(`/api/v1/w/${workspace}/entries`)).toEqual(["hello"]);
    expect(await slugs(`/api/v1/w/${workspace}/p/default/entries`)).toEqual(["hello"]);
    expect((await send(owner, `/api/v1/w/${workspace}/collections/posts/entries/hello`)).status).toBe(200);
    expect((await send(owner, `/api/v1/w/${workspace}/p/nope/entries`)).status).toBe(404);
  });

  it("creates projects (admin) with slugs unique per workspace", async () => {
    const created = await send(owner, "/projects", "POST", { slug: "site", name: "Site", description: "The website" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ slug: "site", name: "Site", description: "The website", isDefault: false });
    expect((await send(owner, "/projects", "POST", { slug: "site", name: "Again" })).status).toBe(409);
    expect((await send(owner, "/projects", "POST", { slug: "Not a slug", name: "Bad" })).status).toBe(400);
  });

  it("keeps projects apart: same collection slugs, separate entries, no reads across", async () => {
    expect((await send(owner, "/collections?project=site", "POST", posts)).status).toBe(201);
    const siteEntry = await publish(owner, "site", "launch");
    const defaultEntry = (await send(owner, "/collections/posts/entries")).body?.data[0].id as string;

    expect(await slugs(`/api/v1/w/${workspace}/p/site/entries`)).toEqual(["launch"]);
    expect(await slugs(`/api/v1/w/${workspace}/entries`)).toEqual(["hello"]);
    expect(await slugs(`/api/v1/w/${workspace}/p/site/entries?collection=posts`)).toEqual(["launch"]);
    expect((await send(owner, `/api/v1/w/${workspace}/p/site/entries/${defaultEntry}`)).status).toBe(404);
    expect((await send(owner, `/api/v1/w/${workspace}/entries/${siteEntry}`)).status).toBe(404);
    expect((await send(owner, `/api/v1/w/${workspace}/p/site/collections/posts/entries/hello`)).status).toBe(404);
    expect((await send(owner, `/api/v1/w/${workspace}/p/site/collections/posts/entries/launch`)).status).toBe(200);

    // The admin API reads the project from ?project=, else the cookie, else the default project.
    expect((await send(owner, `/entries/${defaultEntry}?project=site`)).status).toBe(404);
    expect((await send(owner, `/entries/${siteEntry}`)).status).toBe(404);
    expect((await send(owner, "/collections?project=nope")).status).toBe(404);
    const switched = await send(owner, "/project", "POST", { slug: "site" });
    expect(switched.status).toBe(200);
    const cookie = switched.response.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^kladde_project=[\w-]+; Path=\/; HttpOnly/);
    const inSite = client(projectsEnv);
    inSite.setCookie(`${owner.cookie}; ${cookie.split(";")[0]}`);
    expect((await send(inSite, "/projects")).body?.current).toMatchObject({ slug: "site" });
    expect((await send(inSite, `/entries/${siteEntry}`)).status).toBe(200);
    expect((await send(inSite, `/entries/${defaultEntry}`)).status).toBe(404);
    const back = await send(owner, "/project", "POST", { slug: null });
    expect(back.response.headers.get("set-cookie")).toMatch(/^kladde_project=; .*Max-Age=0/);

    const counts = (await send(owner, "/projects")).body?.data;
    expect(counts).toMatchObject([
      { slug: "default", collectionCount: 1, entryCount: 1 },
      { slug: "site", collectionCount: 1, entryCount: 1 },
    ]);
  });

  it("counts published entries per project apart from drafts, for the custom domain warning", async () => {
    const draft = await send(owner, "/collections/posts/entries?project=site", "POST", {
      slug: "draft-only",
      data: { title: "Draft only" },
    });
    expect(draft.status).toBe(201);
    const listed = (await send(owner, "/projects")).body?.data;
    expect(listed).toMatchObject([
      { slug: "default", entryCount: 1, publishedCount: 1 },
      { slug: "site", entryCount: 2, publishedCount: 1 },
    ]);
    expect((await send(owner, `/entries/${draft.body?.id}?project=site`, "DELETE")).status).toBe(204);
  });

  it("keeps a collection a branch creates in its project through the change request and merge", async () => {
    expect((await send(owner, "/workspace", "PATCH", { versionControl: true })).status).toBe(200);
    expect((await send(owner, "/branches", "POST", { name: "pages" })).status).toBe(201);
    const pages = { slug: "pages", name: "Pages", fields: [{ name: "title", type: "text" }] };
    expect((await send(owner, "/collections?project=site&ref=pages", "POST", pages)).status).toBe(201);
    const names = async (query: string) =>
      (((await send(owner, `/collections?${query}`)).body?.data ?? []) as Array<{ slug: string }>).map((c) => c.slug);
    expect(await names("project=site&ref=pages")).toEqual(["pages", "posts"]);
    expect(await names("ref=pages")).toEqual(["posts"]);
    expect(await names("project=site")).toEqual(["posts"]);

    const opened = await send(owner, "/change-requests", "POST", { branch: "pages", title: "Pages" });
    expect(opened.status).toBe(201);
    const detail = await send(owner, `/change-requests/${opened.body?.number}`);
    expect(detail.body?.docs).toMatchObject([
      { kind: "collection", collection: { slug: "pages", project: { slug: "site" } } },
    ]);
    expect((await send(owner, `/change-requests/${opened.body?.number}/merge`, "POST", {})).status).toBe(200);
    expect(await names("project=site")).toEqual(["pages", "posts"]);
    expect(await names("")).toEqual(["posts"]);
    expect((await send(owner, "/workspace", "PATCH", { versionControl: false })).status).toBe(200);
  });

  it("resolves references inside the project only", async () => {
    const authors = { slug: "authors", name: "Authors", fields: [{ name: "name", type: "text" }] };
    expect((await send(owner, "/collections", "POST", authors)).status).toBe(201);
    const author = (await send(owner, "/collections/authors/entries", "POST", { slug: "lasse", data: { name: "L" } }))
      .body?.id;
    const withAuthor = {
      slug: "articles",
      name: "Articles",
      fields: [{ name: "author", type: "reference", collection: "authors" }],
    };
    expect((await send(owner, "/collections?project=site", "POST", { ...withAuthor })).status).toBe(201);
    const crossing = await send(owner, "/collections/articles/entries?project=site", "POST", {
      slug: "a",
      data: { author },
    });
    expect(crossing.status).toBe(400);
  });

  it("lets members work inside projects but not create, change or delete them", async () => {
    const invited = await send(owner, "/members/invitations", "POST", { email: "writer@example.com", role: "member" });
    expect(invited.status).toBe(201);
    const joined = await writer.request(`/api/v1/invitations/${invited.body?.id}/sign-up`, {
      method: "POST",
      body: { name: "Writer", password: "correct-horse-battery" },
    });
    expect(joined.status).toBe(201);
    writer.setCookie(sessionCookie(joined));

    expect((await send(writer, "/projects")).status).toBe(200);
    expect((await send(writer, "/projects", "POST", { slug: "mine", name: "Mine" })).status).toBe(403);
    expect((await send(writer, "/projects/site", "PATCH", { name: "Renamed" })).status).toBe(403);
    expect((await send(writer, "/projects/site?confirm=Site", "DELETE")).status).toBe(403);
    expect((await send(writer, "/collections?project=site", "POST", { ...posts, slug: "notes" })).status).toBe(403);
    await publish(writer, "site", "from-writer");
    expect(await slugs(`/api/v1/w/${workspace}/p/site/entries`)).toEqual(["from-writer", "launch"]);
  });

  it("renames a project and its slug; the old slug stops resolving", async () => {
    const renamed = await send(owner, "/projects/site", "PATCH", { name: "Website", slug: "web", description: null });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ name: "Website", slug: "web", description: null });
    expect((await send(owner, `/api/v1/w/${workspace}/p/site/entries`)).status).toBe(404);
    expect(await slugs(`/api/v1/w/${workspace}/p/web/entries`)).toEqual(["from-writer", "launch"]);
    expect((await send(owner, "/projects/web", "PATCH", { slug: "default" })).status).toBe(409);
    // The default project can be renamed, and old paths still serve it.
    expect((await send(owner, "/projects/default", "PATCH", { name: "Blog", slug: "blog" })).status).toBe(200);
    expect(await slugs(`/api/v1/w/${workspace}/entries`)).toEqual(["hello"]);
    expect(await slugs(`/api/v1/w/${workspace}/p/blog/entries`)).toEqual(["hello"]);
  });

  it("deletes a project with its collections and entries after its name is typed, recording commits", async () => {
    expect((await send(owner, "/projects/blog?confirm=Blog", "DELETE")).status).toBe(409);
    const wrong = await send(owner, "/projects/web?confirm=web", "DELETE");
    expect(wrong.status).toBe(400);
    expect(wrong.body?.error.issues).toEqual([{ path: "confirm", message: 'Expected "Website"' }]);
    const collections = (await send(owner, "/collections?project=web")).body?.data as Array<{ id: string }>;
    expect(collections).toHaveLength(3);

    expect((await send(owner, "/projects/web?confirm=Website", "DELETE")).status).toBe(204);
    expect((await send(owner, "/projects/web")).status).toBe(404);
    expect((await send(owner, `/api/v1/w/${workspace}/p/web/entries`)).status).toBe(404);
    expect((await send(owner, "/projects")).body?.data).toMatchObject([{ slug: "blog", entryCount: 2 }]);
    expect(await slugs(`/api/v1/w/${workspace}/entries`)).toEqual(["hello"]);

    const db = raw(projectsEnv.DB);
    for (const collection of collections) {
      const commit = await db
        .prepare("select op, message from commits where target_id = ? order by created_at desc limit 1")
        .bind(collection.id)
        .first();
      expect(commit).toEqual({ op: "delete", message: 'Deleted with project "Website"' });
    }
    expect(await db.prepare("select count(*) as n from collections").first()).toEqual({ n: 2 });
  });
});
