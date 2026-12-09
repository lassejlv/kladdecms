import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { CURRENCIES, currencyForCountry, PRO_PRICES } from "../../domain/plans";
import { Auth } from "../../services/auth";
import { Billing, billingEnabled, syncSubscription, verifyWebhook } from "../../services/billing";
import { databaseFor } from "../../services/db";
import { Conflict, Forbidden, NotFound, toErrorResponse } from "../errors";
import { type AppEnv, handler } from "../handler";

const Checkout = Schema.Struct({
  interval: Schema.Literals(["month", "year"]),
  currency: Schema.Literals(CURRENCIES),
});

/** The signed-in member's workspace, and whether they own it. */
const ownership = Effect.gen(function* () {
  const { user, workspaceId } = yield* Auth.use((auth) => auth.requireMember);
  const owner = yield* Billing.use((billing) => billing.isOwner(workspaceId, user.id));
  return { user, workspaceId, owner };
});

const requireOwner = Effect.gen(function* () {
  const billing = yield* Billing;
  if (!billing.enabled) return yield* new NotFound({ message: "Billing is not available on this instance" });
  const scope = yield* ownership;
  if (!scope.owner) return yield* new Forbidden({ message: "Only workspace owners can manage billing" });
  return { ...scope, entitlement: yield* billing.entitlement(scope.workspaceId) };
});

const country = (request: Request) => (request as Request & { cf?: { country?: string } }).cf?.country ?? null;

/** Settings → Plan & billing: the plan from our database, usage from our database, Polar only for checkout and portal. */
export const billingRoutes = new Hono<AppEnv>()
  .get(
    "/",
    handler({}, ({ request }) =>
      Effect.gen(function* () {
        const billing = yield* Billing;
        const { workspaceId, owner } = yield* ownership;
        const [entitlement, usage] = yield* Effect.all([billing.entitlement(workspaceId), billing.usage(workspaceId)], {
          concurrency: 2,
        });
        return {
          enabled: billing.enabled,
          billed: entitlement.billed,
          exempt: entitlement.exempt,
          plan: entitlement.plan,
          limits: entitlement.limits,
          usage,
          subscription: owner ? entitlement.subscription : null,
          canManage: owner,
          currency: currencyForCountry(country(request)),
          prices: PRO_PRICES,
        };
      }),
    ),
  )
  .post(
    "/checkout",
    handler({ body: Checkout }, ({ body, request }) =>
      Effect.gen(function* () {
        const { user, workspaceId, entitlement } = yield* requireOwner;
        if (entitlement.exempt) return yield* new Conflict({ message: "This workspace has no plan limits" });
        if (entitlement.plan === "pro") {
          return yield* new Conflict({ message: "This workspace is already on Pro. Use Manage billing to change it." });
        }
        return yield* Billing.use((billing) =>
          billing.checkout({
            workspaceId,
            interval: body.interval,
            currency: body.currency,
            email: user.email,
            ip: request.headers.get("cf-connecting-ip"),
          }),
        );
      }),
    ),
  )
  .post(
    "/portal",
    handler({}, () =>
      Effect.gen(function* () {
        const { workspaceId, entitlement } = yield* requireOwner;
        if (!entitlement.subscription) {
          return yield* new Conflict({ message: "This workspace has no subscription to manage yet" });
        }
        return yield* Billing.use((billing) => billing.portal(workspaceId, entitlement.customerId));
      }),
    ),
  );

/**
 * Polar's webhook (Standard Webhooks signature): subscription events keep workspace_plan in sync.
 * 404 unless billing is configured, 403 on a bad signature, 202 once handled (or ignored), so Polar
 * only retries real failures.
 */
export const billingWebhook = new Hono<AppEnv>().post("/webhook", async (c) => {
  const secret = c.env.POLAR_WEBHOOK_SECRET?.trim();
  if (!billingEnabled(c.env) || !secret) {
    const { status, body } = toErrorResponse(new NotFound({ message: "Billing is not available on this instance" }));
    return c.json(body, status);
  }
  const raw = await c.req.text();
  if (!(await verifyWebhook(secret, c.req.raw.headers, raw))) {
    const { status, body } = toErrorResponse(new Forbidden({ message: "Invalid webhook signature" }));
    return c.json(body, status);
  }
  const event = JSON.parse(raw) as { readonly type?: string; readonly data?: unknown };
  if (typeof event.type === "string" && event.type.startsWith("subscription.") && event.data) {
    await syncSubscription(c.env, databaseFor(c.env), event.data as never);
  }
  return c.body(null, 202);
});
