import { waitUntil } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { Context } from "effect";
import { driver } from "../db/driver";

export const requestIdHeader = "X-Kladde-RequestId";
export const storageRegionHeader = "X-Kladde-StorageRegion";
/** For Access-Control-Expose-Headers, so browser clients of the public API and media can read both. */
export const kladdeHeaders = [requestIdHeader, storageRegionHeader];

interface RequestState {
  readonly id: string;
  /** The request's origin; the instance URL when BETTER_AUTH_URL is unset (src/services/instance.ts). */
  readonly origin: string | undefined;
  /** A caller's own X-Kladde-RequestId, sanitized: logged as the parent, never used as this request's id. */
  readonly parentId: string | undefined;
  /** The region the last D1 query reported serving from (`meta.served_by_region`). */
  d1Region: string | undefined;
  /** Set when the response is a media file, whose bytes live in R2. */
  media: boolean;
  /** MAINTENANCE_READONLY is on: the D1 guard refuses durable writes. */
  readonly readOnly: boolean;
  /** How this request's D1 session starts: a constraint, or the browser's bookmark. */
  readonly d1: D1SessionConstraint | D1SessionBookmark;
  /** Whether the response hands the browser its new bookmark. */
  readonly rememberBookmark: boolean;
  readonly sessions: Map<D1Database, D1DatabaseSession>;
  firstSession: D1DatabaseSession | undefined;
  /** Postgres clients opened for this request, by connection string, and how to close them. */
  readonly clients: Map<string, unknown>;
  /** Drizzle databases opened for this request, by binding. */
  readonly databases: Map<unknown, unknown>;
  readonly cleanups: Array<() => Promise<unknown>>;
  /** A `select 1` on the session, for the region when every query was a `raw()` without meta. */
  regionProbe: Promise<string | undefined> | undefined;
}

const requests = new AsyncLocalStorage<RequestState>();

/** The request this code runs for, when it runs inside `withRequestContext`. */
export const currentRequest = () => requests.getStore();

/** The request id for the Effect runtime: route programs and error responses read it from here. */
export class RequestContext extends Context.Service<RequestContext, { readonly id: string | undefined }>()(
  "kladde/RequestContext",
) {}

/** Records where a D1 result came from; results without a region (`raw()`, local D1) leave it as is. */
export const noteD1Meta = (meta: Partial<D1Meta> | undefined) => {
  const state = requests.getStore();
  if (state && meta?.served_by_region) state.d1Region = meta.served_by_region.toUpperCase();
};

/**
 * A `select 1` on a public read's session, started with it, for X-Kladde-StorageRegion: drizzle's typed
 * selects use `raw()`, which returns no meta, so this is how the header learns which replica served.
 * Admin, MCP and auth sessions skip it and report the region of a query that returned meta, else the
 * primary's.
 */
const probeRegion = (state: RequestState, database: D1DatabaseSession) => {
  state.regionProbe = database
    .prepare("select 1")
    .all()
    .then(
      (result) => result.meta.served_by_region,
      () => undefined,
    );
};

/**
 * The request's D1 session for a binding, created on first use. Outside a request (cron, tests calling
 * services directly) queries go to the binding itself, which means the primary.
 */
export const d1For = (d1: D1Database): D1Database | D1DatabaseSession => {
  const state = requests.getStore();
  if (!state || typeof d1.withSession !== "function") return d1;
  let session = state.sessions.get(d1);
  if (!session) {
    session = d1.withSession(state.d1);
    state.sessions.set(d1, session);
    if (!state.firstSession && state.d1 === "first-unconstrained") probeRegion(state, session);
    state.firstSession ??= session;
  }
  return session;
};

/** Where a Postgres client for this request is kept and closed; undefined outside a request. */
export const atRequestEnd = () => {
  const state = requests.getStore();
  return (
    state && {
      clients: state.clients,
      databases: state.databases,
      cleanup: (close: () => Promise<unknown>) => state.cleanups.push(close),
    }
  );
};

/** A public read without a bookmark: the request D1 sends to the nearest replica (`first-unconstrained`). */
export const publicReadRequest = () => requests.getStore()?.d1 === "first-unconstrained";

const scopeOf = (id: string, d1: D1SessionConstraint | D1SessionBookmark, options: { readonly readOnly: boolean }) =>
  ({
    id,
    origin: undefined,
    parentId: undefined,
    d1Region: undefined,
    media: false,
    readOnly: options.readOnly,
    d1,
    rememberBookmark: false,
    sessions: new Map(),
    firstSession: undefined,
    regionProbe: undefined,
    clients: new Map(),
    databases: new Map(),
    cleanups: [],
  }) satisfies RequestState;

const closeAll = (state: RequestState) =>
  state.cleanups.length > 0 ? Promise.allSettled(state.cleanups.map((close) => close())) : Promise.resolve();

/**
 * A response whose body is still being produced after it is handed back: an MCP tool call answered
 * over SSE runs its queries while the stream is open, and streamed HTML renders while it is sent.
 */
const streamsAfterReturn = (response: Response) =>
  /^text\/(event-stream|html)\b/i.test(response.headers.get("content-type") ?? "");

/** The response to send, and a promise that settles once its body is sent or the client is gone. */
const untilSent = (response: Response): { readonly response: Response; readonly sent: Promise<unknown> } => {
  if (response.body === null || !streamsAfterReturn(response)) return { response, sent: Promise.resolve() };
  const { readable, writable } = new TransformStream();
  return { response: new Response(readable, response), sent: response.body.pipeTo(writable).catch(() => undefined) };
};

/** Runs work outside a request (the cron) with its own database clients, closed when it is done. */
export const withDatabaseScope = async <A>(env: Pick<Env, "MAINTENANCE_READONLY">, work: () => Promise<A>) => {
  const state = scopeOf(crypto.randomUUID(), "first-primary", { readOnly: env.MAINTENANCE_READONLY === "true" });
  try {
    return await requests.run(state, work);
  } finally {
    await closeAll(state);
  }
};

export const bookmarkCookie = "kladde_d1";
const bookmarkPattern = /^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$/;

const cookieOf = (request: Request, name: string) =>
  new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(request.headers.get("cookie") ?? "")?.[1];

/**
 * Which D1 session a request reads through, with read replication:
 * - MCP, auth, OAuth and discovery start on the primary: their clients carry no cookie, and the
 *   OAuth code a consent just wrote must be there for the token request that follows.
 * - A browser that wrote something carries the bookmark of its last write in `kladde_d1`, so every
 *   replica it reads from has seen its own writes (admin, previews of media and the public API).
 * - Public reads without one (the public API, custom domains, media) start on the nearest replica.
 * - Anything else starts on the primary.
 * Only writes (any method but GET, HEAD and OPTIONS) hand the browser a new bookmark. A read's bookmark
 * adds nothing the browser needs, and a slow read answering after a write would set an older bookmark
 * over the write's one.
 */
export const d1SessionFor = (request: Request, customHost: boolean) => {
  const { pathname } = new URL(request.url);
  const cookie = customHost ? undefined : cookieOf(request, bookmarkCookie);
  const bookmark = cookie && bookmarkPattern.test(cookie) ? cookie : undefined;
  const read = request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS";
  const remember = !read && !customHost;
  const auth = pathname.startsWith("/api/auth/") || pathname.startsWith("/oauth/");
  if (auth || pathname === "/mcp" || pathname.startsWith("/.well-known/")) {
    return { constraint: "first-primary" as const, remember: remember && auth, bookmark };
  }
  const publicRead = read && (customHost || pathname.startsWith("/api/v1/w/") || pathname.startsWith("/media/"));
  if (publicRead) return { constraint: bookmark ?? ("first-unconstrained" as const), remember: false, bookmark };
  return { constraint: bookmark ?? ("first-primary" as const), remember, bookmark };
};

export const readOnlyRequest = () => requests.getStore()?.readOnly === true;

export const noteMediaRead = () => {
  const state = requests.getStore();
  if (state) state.media = true;
};

const parentIdOf = (value: string | null) => (value && /^[\w.:-]{1,128}$/.test(value) ? value : undefined);

/** A region from wrangler.jsonc vars (D1_REGION, DB_REGION, R2_REGION); "UNKNOWN" when unset. */
const configuredRegion = (value: string | undefined) => value?.trim().toUpperCase() || "UNKNOWN";

/**
 * The Worker's edge: gives the request an id (Cloudflare's cf-ray, else a UUID), runs it, then sets
 * X-Kladde-RequestId and X-Kladde-StorageRegion on whatever response comes back, after any Cache API
 * lookup, so a cached copy never carries them. Logs one line per request for `wrangler tail`.
 */
export const withRequestContext = async (
  request: Request,
  env: Pick<Env, "D1_REGION" | "DB_REGION" | "R2_REGION" | "MAINTENANCE_READONLY">,
  serve: () => Response | Promise<Response>,
  { customHost = false }: { readonly customHost?: boolean } = {},
): Promise<Response> => {
  const started = Date.now();
  const d1 = d1SessionFor(request, customHost);
  const state: RequestState = {
    ...scopeOf(request.headers.get("cf-ray") || crypto.randomUUID(), d1.constraint, {
      readOnly: env.MAINTENANCE_READONLY === "true",
    }),
    origin: new URL(request.url).origin,
    parentId: parentIdOf(request.headers.get(requestIdHeader)),
    rememberBookmark: d1.remember,
  };
  // Hyperdrive reports no region, so Postgres instances report the configured one.
  const databaseRegion = configuredRegion(driver === "postgres" ? env.DB_REGION : env.D1_REGION);
  const { pathname, hostname } = new URL(request.url);
  const log = (status: number, region: string) =>
    console.log(
      JSON.stringify({
        requestId: state.id,
        ...(state.parentId ? { parentId: state.parentId } : {}),
        method: request.method,
        host: hostname,
        path: pathname,
        status,
        storageRegion: region,
        ms: Date.now() - started,
      }),
    );
  let response: Response;
  try {
    response = await requests.run(state, serve);
  } catch (error) {
    log(500, databaseRegion);
    waitUntil(closeAll(state));
    throw error;
  }
  // The request's database clients stay open until the body is out (see untilSent).
  const sending = untilSent(response);
  response = sending.response;
  waitUntil(
    sending.sent.then(async () => {
      await closeAll(state);
    }),
  );
  const probed = state.media || state.d1Region ? undefined : await state.regionProbe;
  const region = state.media
    ? configuredRegion(env.R2_REGION)
    : (state.d1Region ?? (probed ? probed.toUpperCase() : databaseRegion));
  try {
    response.headers.set(requestIdHeader, state.id);
  } catch {
    // Responses from fetch() and Response.redirect() have immutable headers.
    response = new Response(response.body, response);
    response.headers.set(requestIdHeader, state.id);
  }
  response.headers.set(storageRegionHeader, region);
  const bookmark = state.rememberBookmark ? state.firstSession?.getBookmark() : undefined;
  if (bookmark && bookmark !== d1.bookmark) {
    response.headers.append(
      "Set-Cookie",
      `${bookmarkCookie}=${bookmark}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax`,
    );
  }
  log(response.status, region);
  return response;
};
