import { waitUntil } from "cloudflare:workers";
import { Effect, Schema } from "effect";
import { type Context, Hono } from "hono";
import { Media, type MediaItem } from "../../services/media";
import { kladdeHeaders, noteMediaRead } from "../../services/request-context";
import { bytesSent, type MediaOwner, mediaEgressLimit, recordMediaEgress } from "../../services/request-limits";
import { edgeCache, Storage } from "../../services/storage";
import { type AppEnv, handler } from "../handler";

/** Browsers keep a file for a year: its URL never points at other bytes. */
const immutable = "public, max-age=31536000, immutable";
/** The edge copy expires after a day, which bounds how long a deleted file keeps resolving in other colos. */
const edgeCacheControl = "public, max-age=86400";

/** Uploaded SVG and text run on the app's own origin, so every file is sandboxed except PDFs (the viewer needs plugins). */
const sandbox = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox";

const headersFor = (item: MediaItem, object: R2Object) => {
  const headers = new Headers({
    "Content-Type": /^text\/|^application\/json$/.test(item.mime) ? `${item.mime}; charset=utf-8` : item.mime,
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(item.filename)}`,
    ETag: object.httpEtag,
    "Last-Modified": object.uploaded.toUTCString(),
    "Accept-Ranges": "bytes",
    "Cache-Control": immutable,
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": kladdeHeaders.join(", "),
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  if (item.mime !== "application/pdf") headers.set("Content-Security-Policy", sandbox);
  return headers;
};

const cachePut = (key: Request, body: ReadableStream, headers: Headers, size: number) => {
  const stored = new Headers(headers);
  stored.set("Cache-Control", edgeCacheControl);
  stored.set("Content-Length", String(size));
  waitUntil(
    edgeCache()
      .put(key, new Response(body, { headers: stored }))
      .catch(() => undefined),
  );
};

/**
 * The single byte range a Range header asks for, clamped to the file: undefined when there is none
 * (or several, which are served whole), null when it can't be satisfied.
 */
export const byteRange = (header: string | null, size: number) => {
  const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null;
  if (!match || (!match[1] && !match[2])) return undefined;
  const [, from, to] = match;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  return start <= end ? { offset: start, length: end - start + 1 } : null;
};

/** The canonical cache key: the path alone, so query strings (room for future transforms) never split it. */
const cacheKeyOf = (request: Request) => {
  const url = new URL(request.url);
  return new Request(url.origin + url.pathname);
};

/** Reads the object from R2 (honouring Range and conditional headers) and fills the edge cache on the way out. */
const fromBucket = handler(
  { access: "workspace", uncounted: true, params: Schema.Struct({ id: Schema.String, filename: Schema.String }) },
  ({ params, request }) =>
    Effect.gen(function* () {
      const item = yield* Media.use((media) => media.object(params.id));
      if (new URL(request.url).pathname !== item.path) {
        return new Response(null, { status: 301, headers: { Location: item.path, "Cache-Control": immutable } });
      }
      const { bucket } = yield* Storage;
      const range = byteRange(request.headers.get("range"), item.size);
      if (range === null) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${item.size}`, "Cache-Control": "no-store" },
        });
      }
      const object = yield* Effect.promise(() =>
        bucket.get(item.key, { onlyIf: request.headers, ...(range ? { range } : {}) }),
      );
      if (!object) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
      const headers = headersFor(item, object);
      const key = cacheKeyOf(request);
      if (!("body" in object)) return new Response(null, { status: 304, headers });

      if (!range) {
        headers.set("Content-Length", String(object.size));
        const [client, cache] = object.body.tee();
        cachePut(key, cache, headers, object.size);
        return new Response(client, { status: 200, headers });
      }

      headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
      headers.set("Content-Length", String(range.length));
      waitUntil(
        bucket.get(item.key).then((full) => {
          if (full) cachePut(key, full.body, headersFor(item, full), full.size);
        }),
      );
      return new Response(object.body, { status: 206, headers });
    }),
);

/**
 * Public file delivery at /media/<workspace slug>/<media id>/<filename>, and at /media/<media id>/<filename>
 * on a workspace's active custom domain (the host names the workspace). Repeat requests are answered
 * from the Cache API, which handles Range and If-None-Match itself, so they never touch D1 or R2.
 */
export const serveMedia = async (c: Context<AppEnv>) => {
  noteMediaRead();
  const host = c.get("hostWorkspace");
  const owner: MediaOwner = host ? { id: host.id } : { slug: c.req.param("workspace") ?? "" };
  const limited = mediaEgressLimit(c.env, owner);
  if (limited) return limited;
  const response = await deliver(c);
  recordMediaEgress(c.env, owner, bytesSent(response));
  return response;
};

const deliver = async (c: Context<AppEnv>) => {
  const conditional = new Headers();
  for (const name of ["range", "if-none-match", "if-modified-since"]) {
    const value = c.req.header(name);
    if (value) conditional.set(name, value);
  }
  const hit = await edgeCache().match(new Request(cacheKeyOf(c.req.raw).url, { headers: conditional }));
  if (!hit) return fromBucket(c);
  const response = new Response(hit.body, hit);
  response.headers.set("Cache-Control", immutable);
  return response;
};

export const delivery = new Hono<AppEnv>().get("/media/:workspace/:id/:filename", serveMedia);
