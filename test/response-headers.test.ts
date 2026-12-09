import { env } from "cloudflare:test";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { app } from "../src/api/app";
import { createDb } from "../src/services/db";
import { withRequestContext } from "../src/services/request-context";
import { edgeCache } from "../src/services/storage";
import { onPostgres } from "./db";
import { json, origin, sessionCookie } from "./helpers";

/** Hyperdrive reports no region, so Postgres responses carry the configured DB_REGION. */
const databaseRegion = onPostgres ? env.DB_REGION : env.D1_REGION;

const headersEnv: Env = { ...env, DB: env.HEADERS_DB };
const admin = "/api/v1/admin";
let cookie = "";
let slug = "";

/** One request through the Worker's edge, the way src/server.ts serves it. */
const serve = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) => {
  const request = new Request(new URL(path, origin), {
    ...init,
    headers: { origin, ...(cookie ? { cookie } : {}), ...init.headers },
  });
  return withRequestContext(request, headersEnv, () => app.fetch(request, headersEnv));
};
const send = (path: string, method: string, body: unknown) =>
  serve(path, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

const idOf = (response: Response) => response.headers.get("x-kladde-requestid") ?? "";
const regionOf = (response: Response) => response.headers.get("x-kladde-storageregion");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const eventually = async (check: () => Promise<boolean>) => {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out");
};

describe("response headers", () => {
  it("sets up a workspace with a published entry", async () => {
    const signUp = await send("/api/auth/sign-up/email", "POST", {
      email: "admin@example.com",
      password: "correct-horse-battery",
      name: "Admin",
    });
    cookie = sessionCookie(signUp);
    slug = (await json(await serve("/api/v1/me"))).workspaces[0].slug;
    const fields = [{ name: "title", type: "text", required: true }];
    expect((await send(`${admin}/collections`, "POST", { slug: "posts", name: "Posts", fields })).status).toBe(201);
    const entry = await json(
      await send(`${admin}/collections/posts/entries`, "POST", { slug: "hej", data: { title: "Hej" } }),
    );
    expect((await serve(`${admin}/entries/${entry.id}/publish`, { method: "POST" })).status).toBe(200);
  });

  it("gives every public API response its own request id and the D1 region, readable cross-origin", async () => {
    const first = await serve(`/api/v1/w/${slug}/entries`, { headers: { origin: "https://site.example" } });
    const second = await serve(`/api/v1/w/${slug}/entries`, { headers: { origin: "https://site.example" } });
    expect(first.status).toBe(200);
    expect((await json(first)).data).toHaveLength(1);
    expect(idOf(first)).toMatch(uuid);
    expect(idOf(second)).toMatch(uuid);
    expect(idOf(second)).not.toBe(idOf(first));
    expect(regionOf(first)).toBe(databaseRegion);
    expect(first.headers.get("access-control-allow-origin")).toBe("*");
    expect(first.headers.get("access-control-expose-headers")).toBe("X-Kladde-RequestId,X-Kladde-StorageRegion");
  });

  it.skipIf(onPostgres)("takes the region from D1's result meta when a query reports one", async () => {
    const replica = { served_by_region: "apac", served_by_primary: false };
    const statement = {
      bind: () => statement,
      all: async () => ({ success: true, results: [], meta: replica }),
      run: async () => ({ success: true, results: [], meta: replica }),
    };
    const d1 = { prepare: () => statement } as unknown as D1Database;
    const request = new Request(`${origin}/api/v1/w/${slug}/entries`);
    const response = await withRequestContext(request, headersEnv, async () => {
      await createDb(d1).run(sql`select 1`);
      return new Response("ok");
    });
    expect(regionOf(response)).toBe("APAC");
  });

  it("uses cf-ray as the id when Cloudflare sends one, and never a caller's own id", async () => {
    const ray = await serve(`/api/v1/w/${slug}/entries`, { headers: { "cf-ray": "8f1c2a3b4c5d6e7f-CPH" } });
    expect(idOf(ray)).toBe("8f1c2a3b4c5d6e7f-CPH");
    const spoofed = await serve(`/api/v1/w/${slug}/entries`, { headers: { "x-kladde-requestid": "mine" } });
    expect(idOf(spoofed)).toMatch(uuid);
  });

  it("puts the request id in error JSON", async () => {
    cookie = "";
    const unauthorized = await serve(`${admin}/collections`);
    expect(unauthorized.status).toBe(401);
    expect((await json(unauthorized)).error).toEqual({
      code: "unauthorized",
      message: "Sign in to use the admin API",
      requestId: idOf(unauthorized),
    });
    const missing = await serve("/api/v1/nothing-here");
    expect(missing.status).toBe(404);
    expect((await json(missing)).error.requestId).toBe(idOf(missing));
    expect(regionOf(missing)).toBe(databaseRegion);
  });

  it("sets both on the /mcp OAuth challenge", async () => {
    const challenge = await serve("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(challenge.status).toBe(401);
    expect(idOf(challenge)).toMatch(uuid);
    expect(regionOf(challenge)).toBe(databaseRegion);
  });

  it("reports the media bucket's region on files, ranges and edge-cache hits, and keeps both out of the cache", async () => {
    cookie = sessionCookie(
      await send("/api/auth/sign-in/email", "POST", { email: "admin@example.com", password: "correct-horse-battery" }),
    );
    const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));
    const body = new Uint8Array([
      0x89,
      ...ascii("PNG\r\n\x1a\n"),
      ...[0, 0, 0, 13],
      ...ascii("IHDR"),
      ...[0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0, 0, 0, 0, 0, 0, 0],
      ...new Array(200).fill(7),
    ]);
    const uploaded = await serve(`${admin}/media?filename=dot.png`, {
      method: "POST",
      body,
      headers: { "content-type": "image/png", "content-length": String(body.byteLength) },
    });
    expect(uploaded.status).toBe(201);
    const { url } = await json(uploaded);
    const path = new URL(url).pathname;

    const full = await serve(path);
    expect(full.status).toBe(200);
    expect(regionOf(full)).toBe(env.R2_REGION);
    expect(full.headers.get("access-control-expose-headers")).toBe("X-Kladde-RequestId, X-Kladde-StorageRegion");
    const ranged = await serve(path, { headers: { range: "bytes=0-7" } });
    expect(ranged.status).toBe(206);
    expect(regionOf(ranged)).toBe(env.R2_REGION);
    expect(idOf(ranged)).not.toBe(idOf(full));

    const key = new Request(new URL(path, origin));
    await eventually(async () => Boolean(await edgeCache().match(key)));
    const stored = await edgeCache().match(key);
    expect(stored?.headers.get("x-kladde-requestid")).toBeNull();
    expect(stored?.headers.get("x-kladde-storageregion")).toBeNull();

    const hits = [await serve(path), await serve(path)];
    for (const hit of hits) {
      expect(hit.status).toBe(200);
      expect(regionOf(hit)).toBe(env.R2_REGION);
      expect(idOf(hit)).toMatch(uuid);
    }
    expect(new Set([idOf(full), idOf(ranged), ...hits.map(idOf)]).size).toBe(4);
  });
});
