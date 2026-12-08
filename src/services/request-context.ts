import { AsyncLocalStorage } from "node:async_hooks";
import { Context } from "effect";

export const requestIdHeader = "X-Kladde-RequestId";
export const storageRegionHeader = "X-Kladde-StorageRegion";
/** For Access-Control-Expose-Headers, so browser clients of the public API and media can read both. */
export const kladdeHeaders = [requestIdHeader, storageRegionHeader];

interface RequestState {
  readonly id: string;
  /** A caller's own X-Kladde-RequestId, sanitized: logged as the parent, never used as this request's id. */
  readonly parentId: string | undefined;
  /** The region the last D1 query reported serving from (`meta.served_by_region`). */
  d1Region: string | undefined;
  /** Set when the response is a media file, whose bytes live in R2. */
  media: boolean;
  /** MAINTENANCE_READONLY is on: the D1 guard refuses durable writes. */
  readonly readOnly: boolean;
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

export const readOnlyRequest = () => requests.getStore()?.readOnly === true;

export const noteMediaRead = () => {
  const state = requests.getStore();
  if (state) state.media = true;
};

const parentIdOf = (value: string | null) => (value && /^[\w.:-]{1,128}$/.test(value) ? value : undefined);

/** A region from wrangler.jsonc vars (D1_REGION, R2_REGION); "UNKNOWN" when an instance leaves it unset. */
const configuredRegion = (value: string | undefined) => value?.trim().toUpperCase() || "UNKNOWN";

/**
 * The Worker's edge: gives the request an id (Cloudflare's cf-ray, else a UUID), runs it, then sets
 * X-Kladde-RequestId and X-Kladde-StorageRegion on whatever response comes back, after any Cache API
 * lookup, so a cached copy never carries them. Logs one line per request for `wrangler tail`.
 */
export const withRequestContext = async (
  request: Request,
  env: Pick<Env, "D1_REGION" | "R2_REGION" | "MAINTENANCE_READONLY">,
  serve: () => Response | Promise<Response>,
): Promise<Response> => {
  const started = Date.now();
  const state: RequestState = {
    id: request.headers.get("cf-ray") || crypto.randomUUID(),
    parentId: parentIdOf(request.headers.get(requestIdHeader)),
    d1Region: undefined,
    media: false,
    readOnly: env.MAINTENANCE_READONLY === "true",
  };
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
    log(500, configuredRegion(env.D1_REGION));
    throw error;
  }
  const region = state.media ? configuredRegion(env.R2_REGION) : (state.d1Region ?? configuredRegion(env.D1_REGION));
  try {
    response.headers.set(requestIdHeader, state.id);
  } catch {
    // Responses from fetch() and Response.redirect() have immutable headers.
    response = new Response(response.body, response);
    response.headers.set(requestIdHeader, state.id);
  }
  response.headers.set(storageRegionHeader, region);
  log(response.status, region);
  return response;
};
