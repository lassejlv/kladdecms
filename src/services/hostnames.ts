import { Context, Effect, Layer, Schema } from "effect";
import { isCloudInstance } from "./auth";

/** A custom hostname as the Cloudflare for SaaS API returns it (only the fields kladde reads). */
export interface CloudflareHostname {
  readonly id: string;
  readonly hostname: string;
  readonly status: string;
  readonly verification_errors?: ReadonlyArray<string>;
  readonly ownership_verification?: { readonly type?: string; readonly name?: string; readonly value?: string };
  readonly ssl?: {
    readonly status?: string;
    readonly validation_errors?: ReadonlyArray<{ readonly message?: string }>;
    readonly validation_records?: ReadonlyArray<{
      readonly txt_name?: string;
      readonly txt_value?: string;
      readonly http_url?: string;
      readonly http_body?: string;
    }>;
  };
}

/** Cloudflare refused the request: `status` is its HTTP status, `message` its first error message. */
export class CloudflareRejected extends Schema.TaggedError<CloudflareRejected>()("CloudflareRejected", {
  status: Schema.Number,
  code: Schema.Number,
  message: Schema.String,
}) {}

export interface CustomDomainsConfig {
  readonly token: string;
  readonly zoneId: string;
  /** The fallback origin customers CNAME to, e.g. customers.kladdecms.com. */
  readonly target: string;
}

/** Custom domains run only on the cloud instance, and only once its Cloudflare for SaaS settings are present. */
export const customDomainsConfig = (env: Env): CustomDomainsConfig | undefined => {
  const token = env.CF_SAAS_TOKEN?.trim();
  const zoneId = env.CF_ZONE_ID?.trim();
  const target = env.CUSTOM_DOMAIN_TARGET?.trim().toLowerCase();
  return isCloudInstance(env) && token && zoneId && target ? { token, zoneId, target } : undefined;
};

interface Envelope<A> {
  readonly success: boolean;
  readonly errors?: ReadonlyArray<{ readonly code?: number; readonly message?: string }>;
  readonly result: A;
}

/** The Cloudflare for SaaS custom hostnames API for one zone. */
export class Hostnames extends Context.Service<
  Hostnames,
  {
    readonly create: (hostname: string) => Effect.Effect<CloudflareHostname, CloudflareRejected>;
    /** Undefined when Cloudflare no longer has the hostname. */
    readonly get: (id: string) => Effect.Effect<CloudflareHostname | undefined, CloudflareRejected>;
    /** Succeeds when the hostname is gone, including when it already was. */
    readonly remove: (id: string) => Effect.Effect<void, CloudflareRejected>;
  }
>()("kladde/Hostnames") {
  /** Calls api.cloudflare.com with the zone-scoped CF_SAAS_TOKEN. Without config every call is a defect. */
  static readonly layer = (env: Env) =>
    Layer.sync(Hostnames, () => {
      const config = customDomainsConfig(env);
      const call = <A>(method: string, path: string, body?: unknown) =>
        Effect.gen(function* () {
          if (!config) return yield* Effect.die(new Error("Custom domains are not configured"));
          const response = yield* Effect.promise(() =>
            fetch(`https://api.cloudflare.com/client/v4/zones/${config.zoneId}/custom_hostnames${path}`, {
              method,
              headers: {
                authorization: `Bearer ${config.token}`,
                ...(body === undefined ? {} : { "content-type": "application/json" }),
              },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
          );
          const envelope = (yield* Effect.promise(() => response.json().catch(() => null))) as Envelope<A> | null;
          if (response.ok && envelope?.success) return envelope.result;
          const [first] = envelope?.errors ?? [];
          return yield* new CloudflareRejected({
            status: response.status,
            code: first?.code ?? 0,
            message: first?.message ?? `Cloudflare answered ${response.status}`,
          });
        }).pipe(Effect.withSpan(`Hostnames.${method}`));

      return Hostnames.of({
        create: (hostname) => call<CloudflareHostname>("POST", "", { hostname, ssl: { method: "http", type: "dv" } }),
        get: (id) =>
          call<CloudflareHostname>("GET", `/${encodeURIComponent(id)}`).pipe(
            Effect.catchIf(
              (error) => error.status === 404,
              () => Effect.succeed(undefined),
            ),
          ),
        remove: (id) =>
          call<unknown>("DELETE", `/${encodeURIComponent(id)}`).pipe(
            Effect.catchIf(
              (error) => error.status === 404,
              () => Effect.void,
            ),
            Effect.asVoid,
          ),
      });
    });
}
