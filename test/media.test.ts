import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { app as api } from "../src/api/app";
import { delivery } from "../src/api/routes/delivery";
import { edgeCache } from "../src/services/storage";
import { client, json, lastMailTo, origin, sessionCookie } from "./helpers";

const mediaEnv: Env = { ...env, DB: env.MEDIA_DB, IS_CLOUD_INSTANCE: "true" };
const admin = "/api/v1/admin";
const password = "correct-horse-battery";

type Client = ReturnType<typeof client>;

const signUpVerified = async (as: Client, email: string, name: string) => {
  await as.request("/api/auth/sign-up/email", { method: "POST", body: { email, password, name } });
  const { pathname, search } = new URL(lastMailTo(email).link);
  as.setCookie(sessionCookie(await as.request(`${pathname}${search}`, { auth: false })));
  const me = await json(await as.request("/api/v1/me"));
  return me.workspaces[0].slug as string;
};

const bytes = (...parts: Array<string | ReadonlyArray<number>>): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    parts.flatMap((part) => (typeof part === "string" ? [...part].map((c) => c.charCodeAt(0)) : [...part])),
  );
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** A PNG header (signature + IHDR) followed by filler: enough for the type check and dimensions. */
const png = (width: number, height: number, filler = 64) =>
  bytes(
    [0x89],
    "PNG\r\n\x1a\n",
    u32(13),
    "IHDR",
    u32(width),
    u32(height),
    [8, 6, 0, 0, 0],
    u32(0),
    new Array(filler).fill(7),
  );
/** A JPEG with an APP0 segment before its SOF0 frame header. */
const jpeg = (width: number, height: number) =>
  bytes(
    [0xff, 0xd8, 0xff, 0xe0, 0, 16],
    "JFIF\0",
    new Array(9).fill(0),
    [0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3],
    new Array(40).fill(1),
  );
const pdf = bytes("%PDF-1.7\n", new Array(32).fill(32));

const upload = (as: Client, filename: string, type: string, body: Uint8Array<ArrayBuffer>, testEnv = mediaEnv) =>
  api.request(
    `${admin}/media?filename=${encodeURIComponent(filename)}`,
    {
      method: "POST",
      headers: { origin, cookie: as.cookie, "content-type": type, "content-length": String(body.byteLength) },
      body,
    },
    testEnv,
  );

const get = (url: string, headers: Record<string, string> = {}) => delivery.request(url, { headers }, mediaEnv);

const objectsUnder = async (prefix: string) => (await env.STORAGE.list({ prefix })).objects.length;

const eventually = async (check: () => Promise<boolean>) => {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out");
};

const alice = client(mediaEnv);
const bob = client(mediaEnv);
let aliceSlug = "";
let bobSlug = "";
let aliceWorkspace = "";

describe("media", () => {
  it("uploads to R2 under a workspace-scoped key and reads image dimensions from the header", async () => {
    aliceSlug = await signUpVerified(alice, "alice@media.test", "Alice");
    bobSlug = await signUpVerified(bob, "bob@media.test", "Bob");
    aliceWorkspace = (await json(await alice.request("/api/v1/me"))).activeWorkspaceId;

    const response = await upload(alice, "Blåbær grød.PNG", "image/png", png(1600, 900));
    expect(response.status).toBe(201);
    const item = await json(response);
    expect(item).toMatchObject({ filename: "Blåbær grød.PNG", mime: "image/png", width: 1600, height: 900, alt: null });
    expect(item.size).toBe(png(1600, 900).byteLength);
    expect(item.url).toBe(`http://localhost:5173/media/${aliceSlug}/${item.id}/blaabaer-groed.png`);
    const stored = await env.STORAGE.head(`w/${aliceWorkspace}/${item.id}/blaabaer-groed.png`);
    expect(stored?.size).toBe(item.size);

    const photo = await json(await upload(alice, "photo.jpg", "image/jpeg", jpeg(640, 480)));
    expect([photo.width, photo.height]).toEqual([640, 480]);
    const doc = await json(await upload(alice, "notes.md", "", bytes("# Hej\n")));
    expect(doc).toMatchObject({ mime: "text/markdown", width: null, height: null });
  });

  it("rejects types outside the allowlist and files whose bytes don't match their type", async () => {
    const html = await upload(alice, "page.html", "text/html", bytes("<script>alert(1)</script>"));
    expect(html.status).toBe(415);
    expect((await json(html)).error.code).toBe("unsupported_type");

    const before = await objectsUnder(`w/${aliceWorkspace}/`);
    const fake = await upload(alice, "fake.png", "image/png", bytes("not really a png at all"));
    expect(fake.status).toBe(400);
    expect((await json(fake)).error.issues).toEqual([
      { path: "body", message: "The file's contents aren't image/png" },
    ]);
    expect(await objectsUnder(`w/${aliceWorkspace}/`)).toBe(before);
  });

  it("enforces the per-file size limit and the workspace quota", async () => {
    const small = { ...mediaEnv, MEDIA_MAX_FILE_MB: String(100 / 1024 / 1024) };
    const big = await upload(alice, "big.png", "image/png", png(10, 10, 200), small);
    expect(big.status).toBe(413);
    expect((await json(big)).error.code).toBe("too_large");

    const used = (await json(await alice.request(`${admin}/media`))).storage.usedBytes;
    const tight = { ...mediaEnv, MEDIA_QUOTA_MB: String((used + 150) / 1024 / 1024) };
    expect((await upload(alice, "fits.png", "image/png", png(1, 1, 60), tight)).status).toBe(201);
    const over = await upload(alice, "over.png", "image/png", png(1, 1, 60), tight);
    expect(over.status).toBe(413);
    expect((await json(over)).error.code).toBe("quota_exceeded");
    expect((await upload(bob, "bob.png", "image/png", png(2, 2), tight)).status).toBe(201);
  });

  it("lists, searches and edits alt text within the workspace", async () => {
    const page = await json(await alice.request(`${admin}/media?q=gr%C3%B8d`));
    expect(page.data.map((item: { filename: string }) => item.filename)).toEqual(["Blåbær grød.PNG"]);
    const images = await json(await alice.request(`${admin}/media?kind=image&limit=2`));
    expect(images.total).toBe(3);
    expect(images.nextCursor).toEqual(expect.any(String));
    const rest = await json(await alice.request(`${admin}/media?kind=image&limit=2&cursor=${images.nextCursor}`));
    expect(rest.data).toHaveLength(1);

    const [item] = page.data;
    const edited = await alice.request(`${admin}/media/${item.id}`, {
      method: "PATCH",
      body: { alt: "  A bowl of porridge " },
    });
    expect((await json(edited)).alt).toBe("A bowl of porridge");
  });

  it("keeps each workspace's media to itself", async () => {
    const [item] = (await json(await alice.request(`${admin}/media?q=gr%C3%B8d`))).data;
    expect((await bob.request(`${admin}/media/${item.id}`)).status).toBe(404);
    expect((await bob.request(`${admin}/media/${item.id}`, { method: "PATCH", body: { alt: "x" } })).status).toBe(404);
    expect((await bob.request(`${admin}/media/${item.id}`, { method: "DELETE" })).status).toBe(404);
    const bobs = await json(await bob.request(`${admin}/media`));
    expect(bobs.data.map((other: { filename: string }) => other.filename)).toEqual(["bob.png"]);

    const collection = { slug: "posts", name: "Posts", fields: [{ name: "cover", type: "media" }] };
    expect((await bob.request(`${admin}/collections`, { method: "POST", body: collection })).status).toBe(201);
    const stolen = await bob.request(`${admin}/collections/posts/entries`, {
      method: "POST",
      body: { slug: "steal", data: { cover: item.id } },
    });
    expect(stolen.status).toBe(400);
    expect((await json(stolen)).error.issues).toEqual([
      { path: "data.cover", message: "Expected the id of a file in the media library" },
    ]);
    expect((await get(item.url.replace(aliceSlug, bobSlug))).status).toBe(404);
  });

  it("validates media fields, expands them in the public API, and protects files in use", async () => {
    const collection = {
      slug: "posts",
      name: "Posts",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "cover", type: "media", accept: "image" },
      ],
    };
    expect((await alice.request(`${admin}/collections`, { method: "POST", body: collection })).status).toBe(201);
    const [cover] = (await json(await alice.request(`${admin}/media?q=gr%C3%B8d`))).data;
    const document = await json(await upload(alice, "menu.pdf", "application/pdf", pdf));

    const wrongKind = await alice.request(`${admin}/collections/posts/entries`, {
      method: "POST",
      body: { slug: "hello", data: { title: "Hello", cover: document.id } },
    });
    expect((await json(wrongKind)).error.issues).toEqual([
      { path: "data.cover", message: "Expected a file of kind image, got application/pdf" },
    ]);
    const entry = await json(
      await alice.request(`${admin}/collections/posts/entries`, {
        method: "POST",
        body: { slug: "hello", data: { title: "Hello", cover: cover.id } },
      }),
    );
    expect(entry.data.cover).toBe(cover.id);
    await alice.request(`${admin}/entries/${entry.id}/publish`, { method: "POST" });

    const published = await json(
      await api.request(`/api/v1/w/${aliceSlug}/collections/posts/entries/hello`, {}, mediaEnv),
    );
    expect(published.data.cover).toEqual({
      id: cover.id,
      url: cover.url,
      filename: "Blåbær grød.PNG",
      mime: "image/png",
      size: cover.size,
      width: 1600,
      height: 900,
      alt: "A bowl of porridge",
    });
    const listed = await json(await api.request(`/api/v1/w/${aliceSlug}/entries`, {}, mediaEnv));
    expect(listed.data[0].data.cover.url).toBe(cover.url);

    const refused = await alice.request(`${admin}/media/${cover.id}`, { method: "DELETE" });
    expect(refused.status).toBe(409);
    expect((await json(refused)).error.message).toContain("is used by 1 entry");
    const detail = await json(await alice.request(`${admin}/media/${cover.id}`));
    expect(detail.usage).toEqual([
      {
        id: entry.id,
        slug: "hello",
        title: "Hello",
        status: "published",
        collection: "posts",
        collectionName: "Posts",
        projectId: (await json(await alice.request(`${admin}/projects`))).current.id,
        fields: ["cover"],
      },
    ]);
    // Files remember the project they were uploaded in; the library can filter on it.
    expect(cover.projectId).toBe(detail.usage[0].projectId);
    const inProject = await json(await alice.request(`${admin}/media?projectId=${cover.projectId}`));
    expect(inProject.data.map((item: { id: string }) => item.id)).toContain(cover.id);
    expect((await json(await alice.request(`${admin}/media?projectId=elsewhere`))).data).toEqual([]);
    expect((await alice.request(`${admin}/media/${document.id}`, { method: "DELETE" })).status).toBe(204);

    expect((await alice.request(`${admin}/media/${cover.id}?force=true`, { method: "DELETE" })).status).toBe(204);
    expect(await env.STORAGE.head(`w/${aliceWorkspace}/${cover.id}/blaabaer-groed.png`)).toBeNull();
    expect((await json(await alice.request(`${admin}/entries/${entry.id}`))).data).toEqual({
      title: "Hello",
      cover: null,
    });
    const after = await json(await api.request(`/api/v1/w/${aliceSlug}/entries/${entry.id}`, {}, mediaEnv));
    expect(after.data.cover).toBeNull();
  });

  it("serves files publicly with immutable caching, ETags and ranges, then from the edge cache", async () => {
    const body = png(4, 4, 1000);
    const item = await json(await upload(alice, "Range Test.png", "image/png", body));
    const first = await get(item.url);
    expect(first.status).toBe(200);
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(body);
    expect(first.headers.get("content-type")).toBe("image/png");
    expect(first.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(first.headers.get("x-content-type-options")).toBe("nosniff");
    expect(first.headers.get("content-security-policy")).toContain("sandbox");
    expect(first.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''Range%20Test.png");
    const etag = first.headers.get("etag") ?? "";
    expect(etag).toMatch(/^".+"$/);

    const ranged = await get(item.url, { range: "bytes=0-7" });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe(`bytes 0-7/${body.byteLength}`);
    expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(body.slice(0, 8));
    expect((await get(item.url, { "if-none-match": etag })).status).toBe(304);

    const renamed = await get(item.url.replace("range-test.png", "other.png"));
    expect(renamed.status).toBe(301);
    expect(renamed.headers.get("location")).toBe(new URL(item.url).pathname);

    const key = new Request(item.url);
    await eventually(async () => Boolean(await edgeCache().match(key)));
    await env.STORAGE.delete(`w/${aliceWorkspace}/${item.id}/range-test.png`);
    const cached = await get(item.url);
    expect(cached.status).toBe(200);
    expect(cached.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(new Uint8Array(await cached.arrayBuffer())).toEqual(body);
    expect((await get(item.url, { range: "bytes=8-15" })).status).toBe(206);

    expect((await alice.request(`${admin}/media/${item.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await edgeCache().match(key)).toBeUndefined();
  });

  it("serves suffix and open-ended ranges straight from R2, and 416 past the end", async () => {
    const body = png(2, 2, 100);
    const size = body.byteLength;
    const suffix = await json(await upload(alice, "suffix.png", "image/png", body));
    const tail = await get(suffix.url, { range: "bytes=-10" });
    expect(tail.status).toBe(206);
    expect(tail.headers.get("content-range")).toBe(`bytes ${size - 10}-${size - 1}/${size}`);
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(body.slice(size - 10));

    const open = await json(await upload(alice, "open.png", "image/png", body));
    const rest = await get(open.url, { range: "bytes=100-" });
    expect(rest.status).toBe(206);
    expect(rest.headers.get("content-range")).toBe(`bytes 100-${size - 1}/${size}`);
    expect(rest.headers.get("content-length")).toBe(String(size - 100));

    const past = await json(await upload(alice, "past.png", "image/png", body));
    const beyond = await get(past.url, { range: `bytes=${size}-` });
    expect(beyond.status).toBe(416);
    expect(beyond.headers.get("content-range")).toBe(`bytes */${size}`);
  });

  it("requires a session to upload", async () => {
    const response = await api.request(
      `${admin}/media?filename=x.png`,
      { method: "POST", headers: { origin, "content-type": "image/png" }, body: png(1, 1) },
      mediaEnv,
    );
    expect(response.status).toBe(401);
  });
});
