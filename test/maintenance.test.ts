import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app } from "../src/api/app";
import { collections } from "../src/db/schema";
import { databaseFor } from "../src/services/db";
import { isDurableWrite } from "../src/services/maintenance";
import { withRequestContext } from "../src/services/request-context";
import { json, origin, sessionCookie } from "./helpers";

const liveEnv: Env = { ...env, DB: env.FREEZE_DB };
const frozenEnv: Env = { ...liveEnv, MAINTENANCE_READONLY: "true" };
const admin = "/api/v1/admin";
const credentials = { email: "admin@example.com", password: "correct-horse-battery" };
let cookie = "";
let slug = "";
let entryId = "";

/** One request through the Worker's edge, as src/server.ts serves it. */
const serve = (
  testEnv: Env,
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
) => {
  const request = new Request(new URL(path, origin), {
    method: init.method ?? "GET",
    headers: {
      origin,
      ...(cookie ? { cookie } : {}),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...init.headers,
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return withRequestContext(request, testEnv, () => app.fetch(request, testEnv));
};

const expectReadOnly = async (response: Response) => {
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("120");
  const { error } = await json(response);
  expect(error.code).toBe("read_only");
  expect(error.message).toMatch(/read-only/);
  expect(error.requestId).toBe(response.headers.get("x-kladde-requestid"));
};

describe("read-only maintenance", () => {
  it("sets up a workspace with a published entry", async () => {
    cookie = sessionCookie(
      await serve(liveEnv, "/api/auth/sign-up/email", { method: "POST", body: { ...credentials, name: "Admin" } }),
    );
    slug = (await json(await serve(liveEnv, "/api/v1/me"))).workspaces[0].slug;
    const fields = [{ name: "title", type: "text", required: true }];
    expect(
      (await serve(liveEnv, `${admin}/collections`, { method: "POST", body: { slug: "posts", name: "Posts", fields } }))
        .status,
    ).toBe(201);
    const entry = await json(
      await serve(liveEnv, `${admin}/collections/posts/entries`, {
        method: "POST",
        body: { slug: "hej", data: { title: "Hej" } },
      }),
    );
    entryId = entry.id;
    expect((await serve(liveEnv, `${admin}/entries/${entryId}/publish`, { method: "POST" })).status).toBe(200);
  });

  it("keeps reads working for signed-in admins and the public API", async () => {
    expect((await serve(frozenEnv, "/api/v1/me")).status).toBe(200);
    expect((await serve(frozenEnv, "/api/auth/get-session")).status).toBe(200);
    expect((await json(await serve(frozenEnv, `${admin}/collections`))).data).toHaveLength(1);
    expect((await serve(frozenEnv, `${admin}/entries/${entryId}`)).status).toBe(200);
    expect((await json(await serve(frozenEnv, `/api/v1/w/${slug}/entries`))).data).toHaveLength(1);
  });

  it("refuses every write with 503 read_only", async () => {
    await expectReadOnly(
      await serve(frozenEnv, `${admin}/collections`, { method: "POST", body: { slug: "x", name: "X", fields: [] } }),
    );
    await expectReadOnly(
      await serve(frozenEnv, `${admin}/entries/${entryId}`, { method: "PATCH", body: { data: { title: "Changed" } } }),
    );
    await expectReadOnly(await serve(frozenEnv, `${admin}/entries/${entryId}`, { method: "DELETE" }));
    await expectReadOnly(await serve(frozenEnv, `${admin}/entries/${entryId}/unpublish`, { method: "POST" }));
    await expectReadOnly(
      await serve(frozenEnv, `${admin}/media?filename=a.png`, {
        method: "POST",
        headers: { "content-type": "image/png" },
      }),
    );
    await expectReadOnly(await serve(frozenEnv, "/api/auth/sign-in/email", { method: "POST", body: credentials }));
    await expectReadOnly(
      await serve(frozenEnv, "/api/auth/sign-up/email", {
        method: "POST",
        body: { email: "new@example.com", password: "x".repeat(12), name: "N" },
      }),
    );
    const entry = await json(await serve(frozenEnv, `${admin}/entries/${entryId}`));
    expect(entry.data).toEqual({ title: "Hej" });
    expect(entry.status).toBe("published");
  });

  it("stops a durable write at the database even when it isn't a POST", async () => {
    const request = new Request(`${origin}/`);
    const attempt = (testEnv: Env) =>
      withRequestContext(request, testEnv, async () => {
        await databaseFor({ DB: env.FREEZE_DB }).update(collections).set({ name: "Renamed" });
        return new Response("written");
      });
    await expect(attempt(frozenEnv)).rejects.toThrow(/read-only/);
    expect((await json(await serve(liveEnv, `${admin}/collections`))).data[0].name).toBe("Posts");
    expect(await (await attempt(liveEnv)).text()).toBe("written");
  });

  it("tells durable writes from session refreshes and rate-limit counters", () => {
    expect(isDurableWrite('insert into "entries" ("id") values (?)')).toBe(true);
    expect(isDurableWrite('update "user" set "name" = ?')).toBe(true);
    expect(isDurableWrite('delete from "media" where "id" = ?')).toBe(true);
    expect(isDurableWrite('insert or replace into "commits" values (?)')).toBe(true);
    expect(isDurableWrite("DROP TABLE entries")).toBe(true);
    expect(isDurableWrite('update "session" set "expires_at" = ?')).toBe(false);
    expect(isDurableWrite('insert into "rate_limit" ("key") values (?)')).toBe(false);
    expect(isDurableWrite('select * from "entries"')).toBe(false);
  });

  it("writes again once the flag is off", async () => {
    expect((await serve(liveEnv, `${admin}/entries/${entryId}/unpublish`, { method: "POST" })).status).toBe(200);
  });
});
