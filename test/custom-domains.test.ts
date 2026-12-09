import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../src/api/app";
import { customHostApi, isCustomHost } from "../src/api/custom-host";
import { normalizeHostname, stateFrom } from "../src/services/custom-domains";
import type { CloudflareHostname } from "../src/services/hostnames";
import { edgeCache } from "../src/services/storage";
import { client, cloudEnv, json, lastMailTo, sessionCookie } from "./helpers";

const zone = "zone-test";
const target = "customers.kladdecms.com";
const domainEnv: Env = { ...cloudEnv, CF_SAAS_TOKEN: "test-token", CF_ZONE_ID: zone, CUSTOM_DOMAIN_TARGET: target };

/** An in-memory Cloudflare custom hostnames API behind a mocked global fetch. */
const cloudflare = {
  hostnames: new Map<string, CloudflareHostname & { tokenSeen: string }>(),
  calls: [] as Array<string>,
  failNextCreate: null as null | { status: number; code: number; message: string },
  activate(hostname: string) {
    for (const record of this.hostnames.values()) {
      if (record.hostname === hostname)
        Object.assign(record, { status: "active", ssl: { status: "active" }, verification_errors: [] });
    }
  },
};

const envelope = (status: number, result: unknown, errors: Array<{ code: number; message: string }> = []) =>
  new Response(JSON.stringify({ success: status < 400, errors, messages: [], result }), {
    status,
    headers: { "content-type": "application/json" },
  });

const originalFetch = globalThis.fetch;
beforeAll(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const prefix = `/client/v4/zones/${zone}/custom_hostnames`;
    if (url.hostname !== "api.cloudflare.com" || !url.pathname.startsWith(prefix)) return originalFetch(input, init);
    cloudflare.calls.push(`${request.method} ${url.pathname.slice(prefix.length) || "/"}`);
    const token = request.headers.get("authorization") ?? "";
    if (token !== "Bearer test-token") return envelope(403, null, [{ code: 10000, message: "Authentication error" }]);
    const id = decodeURIComponent(url.pathname.slice(prefix.length + 1));
    if (request.method === "POST") {
      if (cloudflare.failNextCreate) {
        const { status, code, message } = cloudflare.failNextCreate;
        cloudflare.failNextCreate = null;
        return envelope(status, null, [{ code, message }]);
      }
      const body = (await request.json()) as { hostname: string };
      const record = {
        id: crypto.randomUUID(),
        hostname: body.hostname,
        status: "pending",
        verification_errors: ["custom hostname does not CNAME to this zone."],
        ownership_verification: { type: "txt", name: `_cf-custom-hostname.${body.hostname}`, value: "owner-token" },
        ssl: {
          status: "pending_validation",
          validation_records: [
            { http_url: `http://${body.hostname}/.well-known/pki-validation/x.txt`, http_body: "ca-token" },
          ],
        },
        tokenSeen: token,
      };
      cloudflare.hostnames.set(record.id, record);
      return envelope(200, record);
    }
    const record = cloudflare.hostnames.get(id);
    if (!record) return envelope(404, null, [{ code: 1436, message: "Custom hostname not found" }]);
    if (request.method === "DELETE") {
      cloudflare.hostnames.delete(id);
      return envelope(200, { id });
    }
    return envelope(200, record);
  });
});
afterAll(() => {
  vi.restoreAllMocks();
});

const password = "correct-horse-battery";
const signUpVerified = async (as: ReturnType<typeof client>, email: string) => {
  expect(
    (
      await as.request("/api/auth/sign-up/email", {
        method: "POST",
        body: { email, password, name: email.split("@")[0] },
      })
    ).status,
  ).toBe(200);
  const { pathname, search } = new URL(lastMailTo(email).link);
  const verified = await as.request(`${pathname}${search}`, { auth: false });
  as.setCookie(sessionCookie(verified));
  return json(await as.request("/api/v1/me"));
};

const onHost = (hostname: string, path: string, init: RequestInit = {}) =>
  customHostApi.request(`https://${hostname}${path}`, init, domainEnv);

/** A PNG signature and IHDR followed by filler: enough for the upload's type check and dimensions. */
const png = (filler: number) => {
  const head = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2, 8, 6,
    0, 0, 0, 0, 0, 0, 0,
  ];
  return new Uint8Array([...head, ...new Array(filler).fill(7)]);
};

const upload = (as: ReturnType<typeof client>, filename: string, body: Uint8Array<ArrayBuffer>) =>
  app.request(
    `/api/v1/admin/media?filename=${encodeURIComponent(filename)}`,
    {
      method: "POST",
      headers: {
        origin: "http://localhost:5173",
        cookie: as.cookie,
        "content-type": "image/png",
        "content-length": String(body.byteLength),
      },
      body,
    },
    domainEnv,
  );

const onApp = (url: string, headers: Record<string, string> = {}) => app.request(url, { headers }, domainEnv);

const eventually = async (check: () => Promise<boolean>) => {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out");
};

describe("hostname rules", () => {
  it("lowercases, punycodes and strips a pasted URL", () => {
    expect(normalizeHostname("  Content.Example.COM. ")).toEqual({ hostname: "content.example.com" });
    expect(normalizeHostname("https://cms.example.com/")).toEqual({ hostname: "cms.example.com" });
    expect(normalizeHostname("indhold.blåbær.dk")).toEqual({ hostname: "indhold.xn--blbr-roah.dk" });
  });

  it("rejects apex domains with a clear message", () => {
    expect(normalizeHostname("example.com")).toEqual({
      error: expect.stringMatching(/apex domain.*content\.example\.com/),
    });
    expect(normalizeHostname("example.co.uk")).toEqual({ error: expect.stringMatching(/apex domain/) });
    expect(normalizeHostname("cms.example.co.uk")).toEqual({ hostname: "cms.example.co.uk" });
  });

  it("rejects reserved hosts, wildcards, ports, paths and IPs", () => {
    for (const input of ["kladdecms.com", "app.kladdecms.com", "evil.customers.kladdecms.com", "x.workers.dev"]) {
      expect(normalizeHostname(input)).toEqual({ error: expect.stringMatching(/reserved/) });
    }
    expect(normalizeHostname("cms.example.org", "cms.example.org")).toEqual({
      error: expect.stringMatching(/reserved/),
    });
    expect(normalizeHostname("*.example.com")).toEqual({ error: "That isn't a valid hostname." });
    expect(normalizeHostname("cms.example.com:8443")).toEqual({
      error: expect.stringMatching(/without a port or path/),
    });
    expect(normalizeHostname("cms.example.com/api")).toEqual({
      error: expect.stringMatching(/without a port or path/),
    });
    expect(normalizeHostname("10.0.0.1")).toEqual({ error: "That isn't a valid hostname." });
    expect(normalizeHostname("")).toEqual({ error: expect.stringMatching(/Enter a hostname/) });
  });

  it("maps Cloudflare status to pending, active and error with records", () => {
    const pending = stateFrom(
      {
        id: "1",
        hostname: "cms.example.com",
        status: "pending",
        verification_errors: ["custom hostname does not CNAME to this zone."],
        ownership_verification: { type: "txt", name: "_cf-custom-hostname.cms.example.com", value: "v" },
        ssl: {
          status: "pending_validation",
          validation_records: [{ txt_name: "_acme-challenge.cms.example.com", txt_value: "t" }],
        },
      },
      target,
    );
    expect(pending.status).toBe("pending");
    expect(pending.records.map((record) => [record.type, record.purpose])).toEqual([
      ["CNAME", "routing"],
      ["TXT", "ownership"],
      ["TXT", "certificate"],
    ]);
    expect(pending.errors).toEqual(["custom hostname does not CNAME to this zone."]);
    const active = stateFrom(
      { id: "1", hostname: "cms.example.com", status: "active", ssl: { status: "active" } },
      target,
    );
    expect(active).toEqual({
      status: "active",
      sslStatus: "active",
      records: [{ type: "CNAME", name: "cms.example.com", value: target, purpose: "routing" }],
      errors: [],
    });
    expect(
      stateFrom({ id: "1", hostname: "a.b.c", status: "pending", ssl: { status: "validation_timed_out" } }, target)
        .status,
    ).toBe("error");
    expect(stateFrom({ id: "1", hostname: "a.b.c", status: "blocked" }, target).status).toBe("error");
  });
});

describe("custom domains API", () => {
  const owner = client(domainEnv);
  const other = client(domainEnv);
  let ownerSlug = "";

  it("is a 404 outside cloud mode and without Cloudflare settings", async () => {
    const selfHosted = client(env);
    expect((await selfHosted.request("/api/v1/admin/custom-domains")).status).toBe(404);
    const unconfigured = client({ ...cloudEnv, CF_SAAS_TOKEN: undefined });
    expect((await unconfigured.request("/api/v1/admin/custom-domains")).status).toBe(404);
  });

  it("needs a session", async () => {
    expect((await client(domainEnv).request("/api/v1/admin/custom-domains")).status).toBe(401);
  });

  it("adds a domain, shows the DNS records and keeps one per workspace", async () => {
    ownerSlug = (await signUpVerified(owner, "domains-owner@example.com")).workspaces[0].slug;
    expect(await json(await owner.request("/api/v1/admin/custom-domains"))).toEqual({ data: [], limit: 1 });

    const apex = await owner.request("/api/v1/admin/custom-domains", {
      method: "POST",
      body: { hostname: "example.com" },
    });
    expect(apex.status).toBe(400);
    expect((await json(apex)).error.issues[0]).toMatchObject({
      path: "body.hostname",
      message: expect.stringMatching(/apex/),
    });
    expect(cloudflare.calls).toEqual([]);

    const added = await owner.request("/api/v1/admin/custom-domains", {
      method: "POST",
      body: { hostname: "CMS.Example.com" },
    });
    expect(added.status).toBe(201);
    const domain = await json(added);
    expect(domain).toMatchObject({ hostname: "cms.example.com", status: "pending", sslStatus: "pending_validation" });
    expect(domain.records).toEqual([
      { type: "CNAME", name: "cms.example.com", value: target, purpose: "routing" },
      { type: "TXT", name: "_cf-custom-hostname.cms.example.com", value: "owner-token", purpose: "ownership" },
      {
        type: "HTTP",
        name: "http://cms.example.com/.well-known/pki-validation/x.txt",
        value: "ca-token",
        purpose: "certificate",
      },
    ]);
    expect(domain.errors).toEqual(["custom hostname does not CNAME to this zone."]);
    expect([...cloudflare.hostnames.values()][0]?.tokenSeen).toBe("Bearer test-token");

    const second = await owner.request("/api/v1/admin/custom-domains", {
      method: "POST",
      body: { hostname: "docs.example.com" },
    });
    expect(second.status).toBe(409);
    expect((await json(second)).error.message).toMatch(/already has a custom domain/);
    expect((await json(await owner.request("/api/v1/admin/custom-domains"))).data).toHaveLength(1);
  });

  it("keeps workspaces apart: no shared hostnames, no reading or removing another's domain", async () => {
    await signUpVerified(other, "domains-other@example.com");
    const taken = await other.request("/api/v1/admin/custom-domains", {
      method: "POST",
      body: { hostname: "cms.example.com" },
    });
    expect(taken.status).toBe(409);
    expect((await json(taken)).error.message).toMatch(/already connected/);

    const [ownerDomain] = (await json(await owner.request("/api/v1/admin/custom-domains"))).data;
    expect(await json(await other.request("/api/v1/admin/custom-domains"))).toEqual({ data: [], limit: 1 });
    expect(
      (await other.request(`/api/v1/admin/custom-domains/${ownerDomain.id}/refresh`, { method: "POST" })).status,
    ).toBe(404);
    expect((await other.request(`/api/v1/admin/custom-domains/${ownerDomain.id}`, { method: "DELETE" })).status).toBe(
      404,
    );
    expect(cloudflare.hostnames.size).toBe(1);
  });

  it("drops the row when Cloudflare rejects the hostname", async () => {
    cloudflare.failNextCreate = { status: 409, code: 1406, message: "Duplicate custom hostname found." };
    const duplicate = await other.request("/api/v1/admin/custom-domains", {
      method: "POST",
      body: { hostname: "orphan.example.net" },
    });
    expect(duplicate.status).toBe(409);
    cloudflare.failNextCreate = { status: 400, code: 1411, message: "Custom hostname is invalid." };
    const invalid = await other.request("/api/v1/admin/custom-domains", {
      method: "POST",
      body: { hostname: "bad.example.net" },
    });
    expect(invalid.status).toBe(400);
    expect((await json(invalid)).error.message).toMatch(/Cloudflare rejected bad\.example\.net/);
    expect(await json(await other.request("/api/v1/admin/custom-domains"))).toEqual({ data: [], limit: 1 });
  });

  it("serves the content API on the host only once the domain is active", async () => {
    const collection = { slug: "posts", name: "Posts", fields: [{ name: "title", type: "text", required: true }] };
    expect((await owner.request("/api/v1/admin/collections", { method: "POST", body: collection })).status).toBe(201);
    const entry = await json(
      await owner.request("/api/v1/admin/collections/posts/entries", {
        method: "POST",
        body: { slug: "hello", data: { title: "Hello" } },
      }),
    );
    await owner.request(`/api/v1/admin/entries/${entry.id}/publish`, { method: "POST" });

    const pending = await onHost("cms.example.com", "/entries");
    expect(pending.status).toBe(404);
    expect(await pending.text()).toBe("Not found");

    cloudflare.activate("cms.example.com");
    const [domain] = (await json(await owner.request("/api/v1/admin/custom-domains"))).data;
    const refreshed = await json(
      await owner.request(`/api/v1/admin/custom-domains/${domain.id}/refresh`, { method: "POST" }),
    );
    expect(refreshed).toMatchObject({ status: "active", sslStatus: "active", errors: [] });
    expect(refreshed.records).toEqual([{ type: "CNAME", name: "cms.example.com", value: target, purpose: "routing" }]);

    const list = await onHost("cms.example.com", "/entries");
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("public, max-age=60, stale-while-revalidate=300");
    expect((await json(list)).data.map((item: { slug: string }) => item.slug)).toEqual(["hello"]);
    const bySlug = await onHost("cms.example.com", "/collections/posts/entries/hello");
    expect((await json(bySlug)).data).toEqual({ title: "Hello" });
    expect((await onHost("cms.example.com", `/entries/${entry.id}`)).status).toBe(200);
    const sameAsPath = await client(domainEnv).request(`/api/v1/w/${ownerSlug}/entries`);
    expect(await sameAsPath.json()).toEqual(await (await onHost("cms.example.com", "/entries")).json());

    const missing = await onHost("cms.example.com", "/collections/posts/entries/nope");
    expect(missing.status).toBe(404);
    expect((await json(missing)).error.code).toBe("not_found");
  });

  it("answers nothing but the public read API on a custom domain", async () => {
    for (const path of [
      "/",
      "/api/v1/instance",
      "/api/v1/admin/collections",
      "/api/auth/get-session",
      "/mcp",
      "/sign-in",
      "/w/x/entries",
      "/media/x/y/file.png",
      "/media/only-one-segment",
    ]) {
      const response = await onHost("cms.example.com", path);
      expect(response.status, path).toBe(404);
    }
    expect((await onHost("cms.example.com", "/entries", { method: "POST" })).status).toBe(404);
    expect((await onHost("unknown.example.org", "/entries")).status).toBe(404);
  });

  it("serves the workspace's media on its custom domain and uses that domain in media URLs", async () => {
    const body = png(500);
    const item = await json(await upload(owner, "Cover Photo.png", body));
    expect(item.url).toBe(`https://cms.example.com/media/${item.id}/cover-photo.png`);
    const otherItem = await json(await upload(other, "theirs.png", png(10)));
    expect(otherItem.url).toBe(
      `http://localhost:5173/media/${(await json(await other.request("/api/v1/me"))).workspaces[0].slug}/${otherItem.id}/theirs.png`,
    );

    const gallery = { slug: "gallery", name: "Gallery", fields: [{ name: "cover", type: "media" }] };
    expect((await owner.request("/api/v1/admin/collections", { method: "POST", body: gallery })).status).toBe(201);
    const entry = await json(
      await owner.request("/api/v1/admin/collections/gallery/entries", {
        method: "POST",
        body: { slug: "one", data: { cover: item.id } },
      }),
    );
    await owner.request(`/api/v1/admin/entries/${entry.id}/publish`, { method: "POST" });
    expect((await json(await onHost("cms.example.com", "/collections/gallery/entries/one"))).data.cover.url).toBe(
      item.url,
    );
    const viaApp = await json(
      await client(domainEnv).request(`/api/v1/w/${ownerSlug}/collections/gallery/entries/one`),
    );
    expect(viaApp.data.cover.url).toBe(item.url);

    const path = new URL(item.url).pathname;
    const served = await onHost("cms.example.com", path);
    expect(served.status).toBe(200);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(body);
    expect(served.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(served.headers.get("content-security-policy")).toContain("sandbox");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    const ranged = await onHost("cms.example.com", path, { headers: { range: "bytes=0-7" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe(`bytes 0-7/${body.byteLength}`);
    expect((await onHost("cms.example.com", path, { headers: { range: `bytes=${body.byteLength}-` } })).status).toBe(
      416,
    );
    const etag = served.headers.get("etag") ?? "";
    expect((await onHost("cms.example.com", path, { headers: { "if-none-match": etag } })).status).toBe(304);
    const renamed = await onHost("cms.example.com", path.replace("cover-photo.png", "other.png"));
    expect(renamed.status).toBe(301);
    expect(renamed.headers.get("location")).toBe(path);

    expect((await onHost("cms.example.com", `/media/${otherItem.id}/theirs.png`)).status).toBe(404);
    expect((await onHost("cms.example.com", `/media/${ownerSlug}/${item.id}/cover-photo.png`)).status).toBe(404);

    const appUrl = `http://localhost:5173/media/${ownerSlug}/${item.id}/cover-photo.png`;
    expect((await onApp(appUrl)).status).toBe(200);

    await eventually(async () => Boolean(await edgeCache().match(new Request(appUrl))));
    await eventually(async () => Boolean(await edgeCache().match(new Request(item.url))));
    expect((await owner.request(`/api/v1/admin/media/${item.id}?force=true`, { method: "DELETE" })).status).toBe(204);
    expect(await edgeCache().match(new Request(appUrl))).toBeUndefined();
    expect(await edgeCache().match(new Request(item.url))).toBeUndefined();
    expect((await onHost("cms.example.com", path)).status).toBe(404);
    expect((await onApp(appUrl)).status).toBe(404);
  });

  it("serves the project a domain points at, and falls back to the default project", async () => {
    expect(
      (await owner.request("/api/v1/admin/projects", { method: "POST", body: { slug: "docs", name: "Docs" } })).status,
    ).toBe(201);
    const collection = { slug: "posts", name: "Posts", fields: [{ name: "title", type: "text", required: true }] };
    expect(
      (await owner.request("/api/v1/admin/collections?project=docs", { method: "POST", body: collection })).status,
    ).toBe(201);
    const guide = await json(
      await owner.request("/api/v1/admin/collections/posts/entries?project=docs", {
        method: "POST",
        body: { slug: "guide", data: { title: "Guide" } },
      }),
    );
    await owner.request(`/api/v1/admin/entries/${guide.id}/publish?project=docs`, { method: "POST" });

    const [domain] = (await json(await owner.request("/api/v1/admin/custom-domains"))).data;
    expect(domain.projectId).toBeNull();
    const slugsOn = async (path = "/entries") =>
      (await json(await onHost("cms.example.com", path))).data.map((item: { slug: string }) => item.slug);
    const main = await slugsOn();
    expect(main).toContain("hello");

    const repoint = (project: string | null) =>
      owner.request(`/api/v1/admin/custom-domains/${domain.id}`, { method: "PATCH", body: { project } });
    expect((await repoint("nope")).status).toBe(404);
    const pointed = await repoint("docs");
    expect(pointed.status).toBe(200);
    expect((await json(pointed)).projectId).toBe((await json(await owner.request("/api/v1/admin/projects/docs"))).id);
    expect(await slugsOn()).toEqual(["guide"]);
    expect((await onHost("cms.example.com", "/collections/posts/entries/guide")).status).toBe(200);
    expect((await onHost("cms.example.com", "/collections/posts/entries/hello")).status).toBe(404);
    // The app paths are unchanged: the old one serves the default project, /p/docs the domain's.
    const app = client(domainEnv);
    expect((await json(await app.request(`/api/v1/w/${ownerSlug}/entries`))).data).toHaveLength(main.length);
    expect(await (await app.request(`/api/v1/w/${ownerSlug}/p/docs/entries`)).json()).toEqual(
      await (await onHost("cms.example.com", "/entries")).json(),
    );

    expect((await repoint(null)).status).toBe(200);
    expect(await slugsOn()).toEqual(main);

    // Deleting the project a domain serves sends the domain back to the default project.
    await repoint("docs");
    expect((await owner.request("/api/v1/admin/projects/docs?confirm=Docs", { method: "DELETE" })).status).toBe(204);
    expect((await json(await owner.request("/api/v1/admin/custom-domains"))).data[0].projectId).toBeNull();
    expect(await slugsOn()).toEqual(main);
  });

  it("removes the Cloudflare hostname and stops serving on delete", async () => {
    const [domain] = (await json(await owner.request("/api/v1/admin/custom-domains"))).data;
    expect((await owner.request(`/api/v1/admin/custom-domains/${domain.id}`, { method: "DELETE" })).status).toBe(204);
    expect(cloudflare.hostnames.size).toBe(0);
    expect(cloudflare.calls.at(-1)).toMatch(/^DELETE \/[0-9a-f-]{36}$/);
    expect((await onHost("cms.example.com", "/entries")).status).toBe(404);
    expect(await json(await owner.request("/api/v1/admin/custom-domains"))).toEqual({ data: [], limit: 1 });
  });
});

describe("host routing", () => {
  it("treats only foreign hosts on the cloud instance as custom domains", () => {
    expect(isCustomHost(domainEnv, "cms.example.com")).toBe(true);
    expect(isCustomHost(domainEnv, new URL(domainEnv.BETTER_AUTH_URL ?? "").hostname)).toBe(false);
    expect(isCustomHost(domainEnv, "kladdecms.lassejlv.workers.dev")).toBe(false);
    expect(isCustomHost({ ...domainEnv, TRUSTED_ORIGINS: "https://admin.example.org" }, "admin.example.org")).toBe(
      false,
    );
    expect(isCustomHost(env, "cms.example.com")).toBe(false);
  });
});
