import { applyD1Migrations, env } from "cloudflare:test";
import { expect, it } from "vitest";

/** Runs the workspaces migration against a database that already holds pre-workspace data. */
it("backfills a personal workspace for existing users and moves their content into it", async () => {
  const db = env.BACKFILL_DB;
  const [initial, ...rest] = env.TEST_MIGRATIONS;
  if (!initial) throw new Error("No migrations");
  await applyD1Migrations(db, [initial]);

  const now = Date.now();
  await db.batch([
    db
      .prepare("insert into user (id, name, email, created_at, updated_at) values (?, ?, ?, ?, ?)")
      .bind("u1", "Lasse V.", "lasse@example.com", now, now),
    db
      .prepare("insert into user (id, name, email, created_at, updated_at) values (?, ?, ?, ?, ?)")
      .bind("u2", "Lasse V.", "other@example.com", now + 1, now + 1),
    db
      .prepare("insert into session (id, expires_at, token, created_at, updated_at, user_id) values (?, ?, ?, ?, ?, ?)")
      .bind("s1", now + 60_000, "t1", now, now, "u1"),
    db
      .prepare("insert into collections (id, slug, name, fields) values (?, ?, ?, ?)")
      .bind("c1", "posts", "Posts", "[]"),
    db
      .prepare("insert into entries (id, collection_id, slug, data, status, published_at) values (?, ?, ?, ?, ?, ?)")
      .bind("e1", "c1", "hello", "{}", "published", now),
  ]);

  await applyD1Migrations(db, [initial, ...rest]);

  const workspaces = await db.prepare("select id, name, slug from organization order by created_at").all();
  expect(workspaces.results).toEqual([
    { id: "ws_u1", name: "Lasse V.", slug: "lasse-v" },
    { id: "ws_u2", name: "Lasse V.", slug: "lasse-v-2" },
  ]);
  const members = await db.prepare("select organization_id, user_id, role from member order by user_id").all();
  expect(members.results).toEqual([
    { organization_id: "ws_u1", user_id: "u1", role: "owner" },
    { organization_id: "ws_u2", user_id: "u2", role: "owner" },
  ]);
  expect(await db.prepare("select organization_id from collections where id = 'c1'").first()).toEqual({
    organization_id: "ws_u1",
  });
  expect(await db.prepare("select organization_id, status from entries where id = 'e1'").first()).toEqual({
    organization_id: "ws_u1",
    status: "published",
  });
  expect(await db.prepare("select active_organization_id from session where id = 's1'").first()).toEqual({
    active_organization_id: "ws_u1",
  });
  expect(
    (await db.prepare("select id, is_instance_admin, email_verified from user order by id").all()).results,
  ).toEqual([
    { id: "u1", is_instance_admin: 1, email_verified: 1 },
    { id: "u2", is_instance_admin: 0, email_verified: 1 },
  ]);

  const entriesSql = await db.prepare("select sql from sqlite_master where type = 'table' and name = 'entries'").first<{
    sql: string;
  }>();
  expect(entriesSql?.sql).toMatch(/REFERENCES ["`]collections["`]/);
  expect(entriesSql?.sql).not.toContain("__new_");

  await db.prepare("delete from collections where id = 'c1'").run();
  expect(await db.prepare("select count(*) as n from entries").first()).toEqual({ n: 0 });
});
