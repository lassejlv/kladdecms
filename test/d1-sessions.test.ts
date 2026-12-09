import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app } from "../src/api/app";
import { collections } from "../src/db/schema";
import { createDb } from "../src/services/db";
import { d1SessionFor, withRequestContext } from "../src/services/request-context";
import { onPostgres } from "./db";
import { json, origin, sessionCookie } from "./helpers";

const bookmark = "0000006e-00000002-0000513b-23634e9edf5d8600c85b708545a6513d";
const at = (path: string, init: { method?: string; cookie?: string } = {}) =>
  new Request(new URL(path, origin), {
    method: init.method ?? "GET",
    headers: init.cookie ? { cookie: init.cookie } : {},
  });

/** The binding, recording the constraint or bookmark each session starts from, and which session ran each query. */
const started: Array<string> = [];
const queried: Array<string> = [];
const recording = (d1: D1Database) =>
  new Proxy(d1, {
    get(target, key) {
      if (key === "withSession") {
        return (constraint: string) => {
          started.push(constraint);
          const session = target.withSession(constraint);
          return new Proxy(session, {
            get(inner, name) {
              if (name === "prepare") {
                return (query: string) => {
                  queried.push(constraint);
                  return inner.prepare(query);
                };
              }
              const value = Reflect.get(inner, name, inner);
              return typeof value === "function" ? value.bind(inner) : value;
            },
          });
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
const sessionsEnv: Env = { ...env, DB: recording(env.SESSIONS_DB) };
let cookie = "";

const serve = async (path: string, init: { method?: string; body?: unknown; bookmarkCookie?: string } = {}) => {
  const request = new Request(new URL(path, origin), {
    method: init.method ?? "GET",
    headers: {
      origin,
      cookie: [cookie, init.bookmarkCookie].filter(Boolean).join("; "),
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  started.length = 0;
  queried.length = 0;
  const response = await withRequestContext(request, sessionsEnv, () => app.fetch(request, sessionsEnv));
  return { response, started: [...started], queried: [...queried] };
};

describe.skipIf(onPostgres)("D1 sessions", () => {
  it("starts public reads on any replica and everything else on the primary", () => {
    expect(d1SessionFor(at("/api/v1/w/kladde/entries"), false)).toEqual({
      constraint: "first-unconstrained",
      remember: false,
      bookmark: undefined,
    });
    expect(d1SessionFor(at("/media/kladde/m1/a.png"), false).constraint).toBe("first-unconstrained");
    expect(d1SessionFor(at("/entries"), true).constraint).toBe("first-unconstrained");
    expect(d1SessionFor(at("/api/v1/w/kladde/entries", { method: "POST" }), false).constraint).toBe("first-primary");
    expect(d1SessionFor(at("/api/v1/admin/collections"), false)).toEqual({
      constraint: "first-primary",
      remember: false,
      bookmark: undefined,
    });
    expect(d1SessionFor(at("/api/v1/admin/collections", { method: "POST" }), false).remember).toBe(true);
    expect(d1SessionFor(at("/collections/posts"), false).constraint).toBe("first-primary");
    for (const path of ["/mcp", "/.well-known/oauth-protected-resource/mcp"]) {
      expect(d1SessionFor(at(path, { method: "POST" }), false)).toMatchObject({
        constraint: "first-primary",
        remember: false,
      });
    }
    for (const path of ["/api/auth/sign-in/email", "/api/auth/oauth2/token", "/oauth/consent"]) {
      expect(d1SessionFor(at(path, { method: "POST" }), false)).toMatchObject({
        constraint: "first-primary",
        remember: true,
      });
    }
  });

  it("continues from the browser's bookmark, except where the client can't have written", () => {
    const withBookmark = { cookie: `theme=dark; kladde_d1=${bookmark}` };
    expect(d1SessionFor(at("/api/v1/admin/collections", withBookmark), false)).toEqual({
      constraint: bookmark,
      remember: false,
      bookmark,
    });
    expect(d1SessionFor(at("/api/v1/admin/collections", { ...withBookmark, method: "PATCH" }), false)).toEqual({
      constraint: bookmark,
      remember: true,
      bookmark,
    });
    expect(d1SessionFor(at("/media/kladde/m1/a.png", withBookmark), false)).toEqual({
      constraint: bookmark,
      remember: false,
      bookmark,
    });
    expect(d1SessionFor(at("/api/auth/get-session", withBookmark), false).constraint).toBe("first-primary");
    expect(d1SessionFor(at("/entries", withBookmark), true)).toEqual({
      constraint: "first-unconstrained",
      remember: false,
      bookmark: undefined,
    });
    expect(
      d1SessionFor(at("/api/v1/admin/collections", { cookie: "kladde_d1=not-a-bookmark" }), false).constraint,
    ).toBe("first-primary");
  });

  it("hands the admin a bookmark on a write and reads its next requests through it", async () => {
    const signUp = await serve("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: "admin@example.com", password: "correct-horse-battery", name: "Admin" },
    });
    expect(signUp.started).toEqual(["first-primary"]);
    cookie = sessionCookie(signUp.response);
    const issued = /kladde_d1=([^;]+)/.exec(signUp.response.headers.get("set-cookie") ?? "")?.[1];
    expect(issued).toMatch(/^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$/);
    expect(signUp.response.headers.get("set-cookie")).toMatch(
      /kladde_d1=[^;]+; Path=\/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax/,
    );

    const me = await serve("/api/v1/me", { bookmarkCookie: `kladde_d1=${issued}` });
    expect(me.response.status).toBe(200);
    expect(me.started).toEqual([issued]);
    // Better Auth is built once per isolate (in the sign-up request) but reads through this request's session.
    expect(me.queried.length).toBeGreaterThan(0);
    expect(new Set(me.queried)).toEqual(new Set([issued]));
    expect(me.response.headers.get("set-cookie") ?? "").not.toContain("kladde_d1");
    const slug = (await json(me.response)).workspaces[0].slug;

    const fresh = await serve(`/api/v1/w/${slug}/entries`);
    expect(fresh.response.status).toBe(200);
    expect(fresh.started).toEqual(["first-unconstrained"]);
    expect(fresh.response.headers.get("set-cookie")).toBeNull();
  });

  it("reports the region a session's replica served from when the queries were raw()", async () => {
    const replica = { served_by_region: "enam", served_by_primary: false };
    const statement = {
      bind: () => statement,
      raw: async () => [],
      all: async () => ({ success: true, results: [{ 1: 1 }], meta: replica }),
    };
    const session = { prepare: () => statement, batch: async () => [], getBookmark: () => null };
    const d1 = { withSession: () => session } as unknown as D1Database;
    const response = await withRequestContext(at("/api/v1/w/kladde/entries"), sessionsEnv, async () => {
      await createDb(d1).select({ id: collections.id }).from(collections);
      return new Response("ok");
    });
    expect(response.headers.get("x-kladde-storageregion")).toBe("ENAM");
  });
});
