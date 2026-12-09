import { and, count, eq, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { Conflict, type Forbidden, NotFound, PlanLimit, ValidationFailed } from "../api/errors";
import { customDomains, type DnsRecord, organization, projects, workspacePlan } from "../db/schema";
import { Billing, billingEnabled, entitlementFor, GRACE_MS, planLimitMessage } from "./billing";
import { type Database, Db } from "./db";
import { type CloudflareHostname, customDomainsConfig, Hostnames } from "./hostnames";
import { instanceUrl } from "./instance";
import { projectBySlug } from "./projects";
import { type ProjectRef, requireRole, Workspace } from "./workspace";

/** Custom domains a workspace may connect. One for now; pricing tiers can raise it later. */

/** Hosts that are ours (and every subdomain of them), so no workspace can claim them. */
const RESERVED_DOMAINS = ["kladdecms.com", "workers.dev", "cloudflare.com", "localhost"];

/**
 * Two-label public suffixes where the registrable (apex) domain has three labels, e.g. example.co.uk.
 * Not the full Public Suffix List: it covers the common ones so their apex domains get the clear error.
 */
const TWO_LABEL_SUFFIXES = new Set(
  [
    "co.uk org.uk me.uk ltd.uk plc.uk ac.uk gov.uk net.uk",
    "com.au net.au org.au edu.au gov.au id.au",
    "co.nz net.nz org.nz govt.nz ac.nz",
    "co.jp ne.jp or.jp ac.jp go.jp",
    "co.kr or.kr ne.kr",
    "co.in net.in org.in firm.in gen.in ind.in",
    "co.za org.za web.za",
    "com.br net.br org.br",
    "com.mx org.mx com.ar com.co com.pe com.uy com.ve com.ec",
    "com.cn net.cn org.cn com.hk com.tw com.sg com.my com.ph com.vn",
    "com.tr co.il org.il co.id or.id com.ua com.pl com.es com.pt co.at or.at",
  ]
    .join(" ")
    .split(" "),
);

export type HostnameCheck = { readonly hostname: string } | { readonly error: string };

/**
 * Lowercases and punycodes a hostname a user typed (a pasted URL works too), then checks that it is
 * a subdomain we may connect: apex domains need Enterprise apex proxying, and our own hosts are reserved.
 */
export const normalizeHostname = (input: string, appHost?: string): HostnameCheck => {
  let raw = input.trim().toLowerCase();
  if (!raw) return { error: "Enter a hostname, like content.example.com." };
  if (!raw.includes("://")) raw = `https://${raw}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { error: "That isn't a valid hostname." };
  }
  if (
    url.username ||
    url.password ||
    url.port ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.search ||
    url.hash
  ) {
    return { error: "Enter only the hostname, without a port or path." };
  }
  const hostname = url.hostname.replace(/\.$/, "");
  const labels = hostname.split(".");
  if (
    hostname.length > 253 ||
    labels.length < 2 ||
    labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
    /^[0-9]+$/.test(labels.at(-1) ?? "")
  ) {
    return { error: "That isn't a valid hostname." };
  }
  if (
    RESERVED_DOMAINS.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`)) ||
    hostname === appHost
  ) {
    return { error: `${hostname} is reserved. Use a hostname on a domain you own.` };
  }
  const apexLabels = TWO_LABEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 3 : 2;
  if (labels.length <= apexLabels) {
    return {
      error: `${hostname} is an apex domain, which can't point to kladde with a CNAME. Use a subdomain, like content.${hostname}.`,
    };
  }
  return { hostname };
};

type Row = typeof customDomains.$inferSelect;
type State = Pick<Row, "status" | "sslStatus" | "records" | "errors">;

const BLOCKED = new Set(["blocked", "moved", "deleted", "pending_blocked", "test_blocked", "test_failed"]);
const SSL_FAILED = /(^expired$|^deleted$|^inactive$|_timed_out$)/;

/** The CNAME every custom domain needs: hostname → the fallback origin. */
const routingRecord = (hostname: string, target: string): DnsRecord => ({
  type: "CNAME",
  name: hostname,
  value: target,
  purpose: "routing",
});

/** Maps a Cloudflare custom hostname to the status, records and errors kladde stores and shows. */
export const stateFrom = (hostname: CloudflareHostname, target: string): State => {
  const sslStatus = hostname.ssl?.status ?? null;
  const active = hostname.status === "active" && sslStatus === "active";
  const failed = BLOCKED.has(hostname.status) || (sslStatus !== null && SSL_FAILED.test(sslStatus));
  const records: Array<DnsRecord> = [routingRecord(hostname.hostname, target)];
  if (!active) {
    const ownership = hostname.ownership_verification;
    if (ownership?.name && ownership.value) {
      records.push({ type: "TXT", name: ownership.name, value: ownership.value, purpose: "ownership" });
    }
    for (const record of hostname.ssl?.validation_records ?? []) {
      if (record.txt_name && record.txt_value) {
        records.push({ type: "TXT", name: record.txt_name, value: record.txt_value, purpose: "certificate" });
      } else if (record.http_url && record.http_body) {
        records.push({ type: "HTTP", name: record.http_url, value: record.http_body, purpose: "certificate" });
      }
    }
  }
  const errors = active
    ? []
    : [
        ...new Set([
          ...(hostname.verification_errors ?? []),
          ...(hostname.ssl?.validation_errors ?? []).flatMap((error) => (error.message ? [error.message] : [])),
        ]),
      ];
  return { status: active ? "active" : failed ? "error" : "pending", sslStatus, records, errors };
};

const missingAtCloudflare: State = {
  status: "error",
  sslStatus: null,
  records: [],
  errors: ["Cloudflare has no record of this hostname. Remove it and add it again."],
};

export type CustomDomain = ReturnType<typeof toCustomDomain>;

const toCustomDomain = (row: Row) => ({
  id: row.id,
  hostname: row.hostname,
  /** The project it serves; null is the workspace's default project. */
  projectId: row.projectId,
  status: row.status,
  sslStatus: row.sslStatus,
  records: row.records,
  errors: row.errors,
  checkedAt: row.checkedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

// Host → workspace lookups, kept briefly per isolate so the content API costs one D1 read per minute per host.
const HOST_TTL_MS = 60_000;
type HostWorkspace = {
  readonly id: string;
  readonly slug: string;
  readonly host: string;
  readonly project: ProjectRef;
};
const hostCache = new Map<string, { readonly workspace: HostWorkspace | null; readonly expires: number }>();

export const forgetHost = (hostname: string) => {
  hostCache.delete(hostname);
};

/**
 * The workspace and project an active custom domain serves (its own project, else the workspace's default
 * one), or null. One indexed read, cached for a minute.
 */
export const workspaceForHost = async (db: Database, hostname: string): Promise<HostWorkspace | null> => {
  const now = Date.now();
  const cached = hostCache.get(hostname);
  if (cached && cached.expires > now) return cached.workspace;
  const [row] = await db
    .select({
      id: organization.id,
      slug: organization.slug,
      host: customDomains.hostname,
      project: { id: projects.id, slug: projects.slug, isDefault: projects.isDefault },
    })
    .from(customDomains)
    .innerJoin(organization, eq(organization.id, customDomains.organizationId))
    .leftJoin(
      projects,
      and(
        eq(projects.organizationId, customDomains.organizationId),
        or(
          eq(projects.id, customDomains.projectId),
          and(isNull(customDomains.projectId), eq(projects.isDefault, true)),
        ),
      ),
    )
    .where(and(eq(customDomains.hostname, hostname), eq(customDomains.status, "active")))
    .limit(1);
  const workspace = row?.project ? { ...row, project: row.project } : null;
  if (hostCache.size >= 1000) hostCache.clear();
  hostCache.set(hostname, { workspace, expires: now + HOST_TTL_MS });
  return workspace;
};

/** Pulls one domain's status from Cloudflare and stores it. */
const sync = Effect.fn("CustomDomains.sync")(function* (row: Row, target: string) {
  const db = yield* Db;
  const hostnames = yield* Hostnames;
  const remote = row.cloudflareId ? yield* Effect.orDie(hostnames.get(row.cloudflareId)) : undefined;
  const state = remote ? stateFrom(remote, target) : missingAtCloudflare;
  const [updated] = yield* Effect.orDie(
    db.run((d) =>
      d
        .update(customDomains)
        .set({ ...state, checkedAt: new Date(), updatedAt: new Date() })
        .where(eq(customDomains.id, row.id))
        .returning(),
    ),
  );
  if (state.status !== row.status) forgetHost(row.hostname);
  return updated ?? row;
});

/** Re-checks domains that aren't active yet, and active ones not checked for an hour. For the Cron Trigger. */
export const refreshDue = (env: Env) =>
  Effect.gen(function* () {
    const config = customDomainsConfig(env);
    if (!config) return 0;
    const db = yield* Db;
    const due = yield* Effect.orDie(
      db.run((d) =>
        d
          .select()
          .from(customDomains)
          .where(
            or(ne(customDomains.status, "active"), lt(customDomains.checkedAt, new Date(Date.now() - 60 * 60_000))),
          )
          .limit(50),
      ),
    );
    yield* Effect.forEach(due, (row) => sync(row, config.target), { concurrency: 5, discard: true });
    return due.length;
  });

/**
 * After a downgrade a custom domain keeps serving until the paid period (plus grace) is over; then the
 * Cron Trigger detaches it from Cloudflare and deletes the row. Content and the workspace stay as they are.
 */
export const detachLapsed = (env: Env, now = Date.now()) =>
  Effect.gen(function* () {
    if (!billingEnabled(env)) return 0;
    const db = yield* Db;
    const hostnames = yield* Hostnames;
    // Only workspaces that had a paid plan whose period (plus grace) is over. A domain is never detached
    // because a workspace is simply on Free without a plan row: those domains predate billing.
    const rows = yield* Effect.orDie(
      db.run((d) =>
        d
          .select({
            id: customDomains.id,
            organizationId: customDomains.organizationId,
            hostname: customDomains.hostname,
            cloudflareId: customDomains.cloudflareId,
          })
          .from(customDomains)
          .innerJoin(workspacePlan, eq(workspacePlan.organizationId, customDomains.organizationId))
          .where(
            and(
              isNotNull(workspacePlan.currentPeriodEnd),
              lt(workspacePlan.currentPeriodEnd, new Date(now - GRACE_MS)),
            ),
          )
          .limit(200),
      ),
    );
    const workspaceIds = [...new Set(rows.map((row) => row.organizationId))];
    const lapsed = new Set<string>();
    for (const id of workspaceIds) {
      // The same entitlement every other limit uses, so exempt workspaces (the instance admin's) are left alone.
      const { limits, exempt } = yield* Effect.orDie(db.run((d) => entitlementFor(env, d, id)));
      if (!exempt && limits.customDomains === 0) lapsed.add(id);
    }
    const doomed = rows.filter((row) => lapsed.has(row.organizationId));
    yield* Effect.forEach(
      doomed,
      (row) =>
        Effect.gen(function* () {
          if (row.cloudflareId) yield* Effect.orDie(hostnames.remove(row.cloudflareId));
          yield* Effect.orDie(db.run((d) => d.delete(customDomains).where(eq(customDomains.id, row.id))));
          forgetHost(row.hostname);
        }),
      { concurrency: 5, discard: true },
    );
    return doomed.length;
  });

const validation = (message: string) => new ValidationFailed({ message, issues: [{ path: "body.hostname", message }] });

/** The active workspace's custom domains: add, list, refresh from Cloudflare, remove. */
export class CustomDomains extends Context.Service<
  CustomDomains,
  {
    readonly list: Effect.Effect<ReadonlyArray<CustomDomain>>;
    /** How many custom domains the workspace's plan allows. */
    readonly limit: Effect.Effect<number>;
    /** Adding, refreshing and removing take an admin or owner. */
    readonly add: (
      hostname: string,
    ) => Effect.Effect<CustomDomain, ValidationFailed | Conflict | PlanLimit | Forbidden>;
    readonly refresh: (id: string) => Effect.Effect<CustomDomain, NotFound | Forbidden>;
    readonly remove: (id: string) => Effect.Effect<void, NotFound | Forbidden>;
    /** Points the domain at a project (by slug); null is the default project. */
    readonly setProject: (id: string, project: string | null) => Effect.Effect<CustomDomain, NotFound | Forbidden>;
  }
>()("kladde/CustomDomains") {
  static readonly layer = (env: Env) =>
    Layer.effect(
      CustomDomains,
      Effect.gen(function* () {
        const db = yield* Db;
        const billing = yield* Billing;
        const hostnames = yield* Hostnames;
        const workspace = yield* Workspace;
        const target = customDomainsConfig(env)?.target ?? "";
        const appHost = URL.canParse(instanceUrl(env)) ? new URL(instanceUrl(env)).hostname : undefined;
        const inWorkspace = eq(customDomains.organizationId, workspace.id);
        const services = Layer.mergeAll(Layer.succeed(Db, db), Layer.succeed(Hostnames, hostnames));
        const manage = requireRole(workspace, "admin", "Only workspace admins and owners can manage custom domains");

        const find = (id: string) =>
          Effect.orDie(
            db.run((d) => d.query.customDomains.findFirst({ where: and(inWorkspace, eq(customDomains.id, id)) })),
          ).pipe(
            Effect.flatMap((row) =>
              row ? Effect.succeed(row) : Effect.fail(new NotFound({ message: "Custom domain not found" })),
            ),
          );

        const list = Effect.orDie(
          db.run((d) => d.select().from(customDomains).where(inWorkspace).orderBy(customDomains.createdAt)),
        ).pipe(Effect.map((rows) => rows.map(toCustomDomain)));

        const limit = billing.entitlement(workspace.id).pipe(Effect.map(({ limits }) => limits.customDomains));

        const add = Effect.fn("CustomDomains.add")(function* (input: string) {
          yield* manage;
          const checked = normalizeHostname(input, appHost);
          if ("error" in checked) return yield* validation(checked.error);
          const { hostname } = checked;
          const allowed = yield* limit;
          if (allowed === 0)
            return yield* new PlanLimit({ limit: "custom_domains", message: planLimitMessage.customDomains });
          const [{ total } = { total: 0 }] = yield* Effect.orDie(
            db.run((d) => d.select({ total: count() }).from(customDomains).where(inWorkspace)),
          );
          if (total >= allowed) {
            return yield* new Conflict({
              message: "This workspace already has a custom domain. Remove it before you add another.",
            });
          }
          const id = crypto.randomUUID();
          yield* db
            .run((d) =>
              d.insert(customDomains).values({
                id,
                organizationId: workspace.id,
                hostname,
                records: [routingRecord(hostname, target)],
                errors: [],
              }),
            )
            .pipe(
              Effect.catchTag("UniqueViolation", () =>
                Effect.fail(new Conflict({ message: `${hostname} is already connected to a kladde workspace.` })),
              ),
            );
          const discard = Effect.orDie(db.run((d) => d.delete(customDomains).where(eq(customDomains.id, id))));
          const remote = yield* hostnames.create(hostname).pipe(
            Effect.tapError(() => discard),
            Effect.catchTag("CloudflareRejected", (error): Effect.Effect<never, Conflict | ValidationFailed> => {
              if (error.status === 409 || error.code === 1406) {
                return Effect.fail(
                  new Conflict({ message: `${hostname} is already connected to a kladde workspace.` }),
                );
              }
              if (error.status === 400 || error.status === 422) {
                return Effect.fail(validation(`Cloudflare rejected ${hostname}: ${error.message}`));
              }
              return Effect.die(error);
            }),
          );
          const [row] = yield* Effect.orDie(
            db.run((d) =>
              d
                .update(customDomains)
                .set({ cloudflareId: remote.id, ...stateFrom(remote, target), checkedAt: new Date() })
                .where(eq(customDomains.id, id))
                .returning(),
            ),
          );
          if (!row) return yield* Effect.die(new Error("Custom domain vanished after insert"));
          forgetHost(hostname);
          return toCustomDomain(row);
        });

        const refresh = Effect.fn("CustomDomains.refresh")(function* (id: string) {
          yield* manage;
          const row = yield* find(id);
          return toCustomDomain(yield* sync(row, target).pipe(Effect.provide(services)));
        });

        const remove = Effect.fn("CustomDomains.remove")(function* (id: string) {
          yield* manage;
          const row = yield* find(id);
          if (row.cloudflareId) yield* Effect.orDie(hostnames.remove(row.cloudflareId));
          yield* Effect.orDie(db.run((d) => d.delete(customDomains).where(eq(customDomains.id, row.id))));
          forgetHost(row.hostname);
        });

        const setProject = Effect.fn("CustomDomains.setProject")(function* (id: string, slug: string | null) {
          yield* manage;
          const row = yield* find(id);
          const project =
            slug === null ? undefined : yield* Effect.orDie(db.run((d) => projectBySlug(d, workspace.id, slug)));
          if (slug !== null && !project) return yield* new NotFound({ message: `Project "${slug}" not found` });
          const [updated] = yield* Effect.orDie(
            db.run((d) =>
              d
                .update(customDomains)
                .set({ projectId: project && !project.isDefault ? project.id : null, updatedAt: new Date() })
                .where(eq(customDomains.id, row.id))
                .returning(),
            ),
          );
          if (!updated) return yield* new NotFound({ message: "Custom domain not found" });
          forgetHost(row.hostname);
          return toCustomDomain(updated);
        });

        return CustomDomains.of({ list, limit, add, refresh, remove, setProject });
      }),
    );
}
