import { afterAll, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import postgres from "postgres";

/** drizzle-pg/0004_projects against a database that already holds workspaces, content, media and a domain. */
const adminUrl = process.env.TEST_POSTGRES_URL ?? "postgres://kladde:kladde@localhost:5432/kladde";
const name = "kladde_projects_migration";

const statementsOf = (files: ReadonlyArray<string>) =>
  files
    .flatMap((file) => readFileSync(`./drizzle-pg/${file}`, "utf8").split("--> statement-breakpoint"))
    .map((statement) => statement.trim())
    .filter(Boolean);

const files = readdirSync("./drizzle-pg")
  .filter((file) => file.endsWith(".sql"))
  .sort();
const index = files.indexOf("0004_projects.sql");

const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
afterAll(async () => {
  await admin.unsafe(`drop database if exists "${name}" with (force)`);
  await admin.end();
});

test("gives every workspace a default project holding all its collections, and keeps every row", async () => {
  expect(index).toBeGreaterThan(0);
  await admin.unsafe(`drop database if exists "${name}" with (force)`);
  await admin.unsafe(`create database "${name}"`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const db = postgres(url.toString(), { max: 1, onnotice: () => {} });
  try {
    for (const statement of statementsOf(files.slice(0, index))) await db.unsafe(statement);
    await db.unsafe(`
      insert into organization (id, name, slug, created_at) values ('w1', 'One', 'one', now()), ('w2', 'Two', 'two', now());
      insert into collections (id, organization_id, slug, name, fields) values
        ('c1', 'w1', 'posts', 'Posts', '[]'), ('c2', 'w1', 'pages', 'Pages', '[]'), ('c3', 'w2', 'posts', 'Posts', '[]');
      insert into entries (id, organization_id, collection_id, slug, data, status) values
        ('e1', 'w1', 'c1', 'hello', '{}', 'published'), ('e2', 'w1', 'c2', 'about', '{}', 'draft'),
        ('e3', 'w2', 'c3', 'hello', '{}', 'published');
      insert into media (id, organization_id, key, filename, mime, size) values ('m1', 'w1', 'w/w1/m1/a.png', 'a.png', 'image/png', 1);
      insert into custom_domains (id, organization_id, hostname, status, records, errors) values
        ('d1', 'w1', 'content.example.com', 'active', '[]', '[]');
    `);
    for (const statement of statementsOf(files.slice(index))) await db.unsafe(statement);

    const projects = await db<{ organization_id: string; slug: string; name: string; is_default: boolean }[]>`
      select organization_id, slug, name, is_default from projects order by organization_id`;
    expect(projects.map((row) => ({ ...row }))).toEqual([
      { organization_id: "w1", slug: "default", name: "Default", is_default: true },
      { organization_id: "w2", slug: "default", name: "Default", is_default: true },
    ]);
    const misplaced = await db`
      select c.id from collections c join projects p on p.id = c.project_id
      where p.organization_id <> c.organization_id or not p.is_default`;
    expect(misplaced).toHaveLength(0);
    const [counts] = await db`select
      (select count(*)::int from collections) as collections,
      (select count(*)::int from entries) as entries,
      (select count(*)::int from media where project_id is not null) as media,
      (select count(*)::int from custom_domains where project_id is null) as domains`;
    expect({ ...counts }).toEqual({ collections: 3, entries: 3, media: 1, domains: 1 });
    // Backfilled first, then NOT NULL.
    const [column] = await db`select is_nullable from information_schema.columns
      where table_name = 'collections' and column_name = 'project_id'`;
    expect(column?.is_nullable).toBe("NO");
  } finally {
    await db.end();
  }
});
