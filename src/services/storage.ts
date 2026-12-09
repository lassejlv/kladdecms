import { Context, Layer } from "effect";
import { instanceUrl } from "./instance";

const megabytes = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Math.round((Number.isFinite(parsed) && parsed > 0 ? parsed : fallback) * 1024 * 1024);
};

/** Upload limits: MEDIA_MAX_FILE_MB per file (default 25) and MEDIA_QUOTA_MB per workspace (default 1024). */
export const mediaLimits = (env: Pick<Env, "MEDIA_MAX_FILE_MB" | "MEDIA_QUOTA_MB">) => ({
  maxFileBytes: megabytes(env.MEDIA_MAX_FILE_MB, 25),
  quotaBytes: megabytes(env.MEDIA_QUOTA_MB, 1024),
});

/** The R2 bucket that holds media bytes, the upload limits, and the origin media URLs are built on. */
export class Storage extends Context.Service<
  Storage,
  {
    readonly bucket: R2Bucket;
    readonly maxFileBytes: number;
    readonly quotaBytes: number;
    /** The instance's canonical origin (BETTER_AUTH_URL), so a file's URL is the same from every host. */
    readonly origin: string;
  }
>()("kladde/Storage") {
  static readonly layer = (env: Env) =>
    Layer.sync(Storage, () => ({
      bucket: env.STORAGE,
      ...mediaLimits(env),
      origin: new URL(instanceUrl(env)).origin,
    }));
}

/** The Workers default cache (the DOM lib's CacheStorage type doesn't know it). */
export const edgeCache = () => (caches as CacheStorage & { readonly default: Cache }).default;
