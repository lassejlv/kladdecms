import { Database as SQLite } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import * as schema from "../src/db/schema.sqlite";
import { copy, endpoint, tables } from "./db-copy";
import { freshDatabase } from "./postgres-migrations";

const adminUrl = process.env.TEST_POSTGRES_URL ?? "postgres://kladde:kladde@localhost:5432/kladde";
const dir = mkdtempSync(join(tmpdir(), "kladde-copy-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A local D1-shaped database with every migration in drizzle/ applied. */
const migratedSqlite = (name: string) => {
  const path = join(dir, name);
  const db = new SQLite(path);
  for (const file of readdirSync("drizzle")
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    for (const statement of readFileSync(join("drizzle", file), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) db.exec(statement);
    }
  }
  db.close();
  return path;
};

const at = (iso: string) => new Date(iso);

/** Rows covering every column kind: JSON with nesting and key order, booleans, ms timestamps, big integers, unicode, nulls. */
const seed = (path: string) => {
  const db = drizzle(new SQLite(path), { schema });
  db.insert(schema.user)
    .values({
      id: "u1",
      name: "Ærø Ø",
      email: "a@example.com",
      emailVerified: true,
      isInstanceAdmin: false,
      createdAt: at("2026-12-01T10:00:00.123Z"),
      updatedAt: at("2026-12-01T10:00:00.456Z"),
    })
    .run();
  db.insert(schema.organization)
    .values({
      id: "o1",
      name: "Blåbær",
      slug: "blaabaer",
      createdAt: at("2026-12-01T10:00:01.000Z"),
      versionControl: true,
    })
    .run();
  db.insert(schema.member)
    .values({ id: "m1", organizationId: "o1", userId: "u1", role: "owner", createdAt: at("2026-12-01T10:00:02.000Z") })
    .run();
  db.insert(schema.projects)
    .values({ id: "p1", organizationId: "o1", slug: "default", name: "Default", isDefault: true })
    .run();
  db.insert(schema.collections)
    .values({
      id: "c1",
      organizationId: "o1",
      projectId: "p1",
      slug: "posts",
      name: "Posts",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "rating", type: "number" },
      ],
    })
    .run();
  db.insert(schema.entries)
    .values({
      id: "e1",
      organizationId: "o1",
      collectionId: "c1",
      slug: "hej",
      data: { title: "Hej 👋", rating: 4.5, nested: { z: 1, a: [true, null, "x"] } },
      status: "published",
      publishedAt: at("2026-12-02T08:30:00.999Z"),
    })
    .run();
  db.insert(schema.entries)
    .values({ id: "e2", organizationId: "o1", collectionId: "c1", slug: "draft", data: {}, status: "draft" })
    .run();
  db.insert(schema.rateLimit)
    .values({ id: "r1", key: "127.0.0.1/sign-in", count: 3, lastRequest: 1796767759123 })
    .run();
  db.insert(schema.media)
    .values({
      id: "md1",
      organizationId: "o1",
      projectId: "p1",
      key: "w/o1/md1/a.png",
      filename: "a.png",
      mime: "image/png",
      size: 123456789,
      width: null,
      height: 10,
      alt: null,
    })
    .run();
};

test("tables come parents first", () => {
  const order = tables().map((table) => table.name);
  expect(order.indexOf("user")).toBeLessThan(order.indexOf("account"));
  expect(order.indexOf("organization")).toBeLessThan(order.indexOf("entries"));
  expect(order.indexOf("collections")).toBeLessThan(order.indexOf("entries"));
  expect(order.indexOf("change_requests")).toBeLessThan(order.indexOf("change_request_events"));
});

test("copies D1 to Postgres and back, identical by count and SHA-256 on every table", async () => {
  const original = migratedSqlite("original.sqlite");
  seed(original);
  const pgUrl = await freshDatabase(adminUrl, "kladde_copy_test");

  const there = await copy(endpoint(`sqlite:${original}`), endpoint(`postgres:${pgUrl}`));
  expect(there.every((row) => row.match)).toBe(true);
  expect(there.find((row) => row.table === "entries")).toMatchObject({ source: 2, target: 2 });

  const back = migratedSqlite("back.sqlite");
  expect((await copy(endpoint(`postgres:${pgUrl}`), endpoint(`sqlite:${back}`))).every((row) => row.match)).toBe(true);
  const roundTrip = await copy(endpoint(`sqlite:${original}`), endpoint(`sqlite:${back}`), { verifyOnly: true });
  expect(roundTrip.every((row) => row.match)).toBe(true);

  const db = new SQLite(back);
  const entry = db
    .query<{ data: string; published_at: number }, []>("select data, published_at from entries where id = 'e1'")
    .get();
  expect(entry?.data).toBe(JSON.stringify({ title: "Hej 👋", rating: 4.5, nested: { z: 1, a: [true, null, "x"] } }));
  expect(entry?.published_at).toBe(Date.parse("2026-12-02T08:30:00.999Z"));
  db.close();
});

test("refuses a target that already has rows, and reports a difference", async () => {
  const source = migratedSqlite("source.sqlite");
  seed(source);
  const target = migratedSqlite("target.sqlite");
  expect((await copy(endpoint(`sqlite:${source}`), endpoint(`sqlite:${target}`))).every((row) => row.match)).toBe(true);
  await expect(copy(endpoint(`sqlite:${source}`), endpoint(`sqlite:${target}`))).rejects.toThrow(/not empty/);

  new SQLite(target).exec("update entries set slug = 'changed' where id = 'e2'");
  const report = await copy(endpoint(`sqlite:${source}`), endpoint(`sqlite:${target}`), { verifyOnly: true });
  expect(report.filter((row) => !row.match).map((row) => row.table)).toEqual(["entries"]);
});

test("refuses a target without the schema", async () => {
  const empty = join(dir, "empty.sqlite");
  new SQLite(empty).close();
  const source = migratedSqlite("schema-source.sqlite");
  await expect(copy(endpoint(`sqlite:${source}`), endpoint(`sqlite:${empty}`))).rejects.toThrow(
    /apply the migrations first/,
  );
});
