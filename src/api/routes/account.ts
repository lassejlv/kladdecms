import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { user as users } from "../../db/schema";
import { currencyForCountry, PRO_PRICES } from "../../domain/plans";
import { deletionPlan, kickDeletion, requestDeletion } from "../../services/account-deletion";
import { Auth, createAuth, isCloudInstance } from "../../services/auth";
import { Billing } from "../../services/billing";
import { Db } from "../../services/db";
import { Conflict, NotFound, ValidationFailed } from "../errors";
import { type AppEnv, handler } from "../handler";

const ConfirmDeletion = Schema.Struct({ email: Schema.String, password: Schema.String });

/** Deleting an account is a cloud feature; a self-hosted instance's admin is its operator. */
const cloudOnly = (env: Env) =>
  isCloudInstance(env)
    ? Effect.void
    : Effect.fail(new NotFound({ message: "Deleting an account is not available on this instance" }));

const planFor = (userId: string) => Db.use((db) => db.run((d) => deletionPlan(d, userId))).pipe(Effect.orDie);

const invalid = (path: string, message: string) => new ValidationFailed({ message, issues: [{ path, message }] });

/** Instance and account routes: what the admin UI needs before it knows a workspace. */
export const account = new Hono<AppEnv>()
  .get(
    "/instance",
    handler({ access: "public" }, () => Auth.use((auth) => auth.instance)),
  )
  /** Pro's prices and the visitor's currency (from their country), for the landing page's pricing section. */
  .get("/pricing", (c) => {
    const country = (c.req.raw as Request & { cf?: { country?: string } }).cf?.country;
    return c.json({ currency: currencyForCountry(country), prices: PRO_PRICES }, 200, {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "private, max-age=3600",
      Vary: "Origin",
    });
  })
  .get(
    "/me",
    handler({ access: "user" }, () =>
      Effect.gen(function* () {
        const auth = yield* Auth;
        const { user, workspaceId } = yield* auth.requireMember;
        const [workspaces, entitlement] = yield* Effect.all(
          [auth.workspaces(user.id), Billing.use((billing) => billing.entitlement(workspaceId))],
          { concurrency: 2 },
        );
        return {
          user: { id: user.id, email: user.email, name: user.name, isInstanceAdmin: user.isInstanceAdmin },
          workspaces,
          activeWorkspaceId: workspaceId,
          billing: Boolean(yield* Billing.use((billing) => Effect.succeed(billing.enabled))),
          plan: entitlement.billed ? entitlement.plan : null,
        };
      }),
    ),
  )
  /** Settings → Account → Delete account: what would be deleted, left, or blocks it. */
  .get(
    "/account/deletion",
    handler({ access: "user" }, ({ env }) =>
      Effect.gen(function* () {
        yield* cloudOnly(env);
        const user = yield* Auth.use((auth) => auth.requireUser);
        return yield* planFor(user.id);
      }),
    ),
  )
  /**
   * Deletes the signed-in account after the typed email and the password check out. Refused while it
   * is the only owner of a workspace others are in. The account is locked out at once; the rest runs
   * as a job (src/services/account-deletion.ts) and a mail confirms when it's done.
   */
  .post(
    "/account/deletion",
    handler({ access: "user", body: ConfirmDeletion }, ({ body, env, request }) =>
      Effect.gen(function* () {
        yield* cloudOnly(env);
        const user = yield* Auth.use((auth) => auth.requireUser);
        if (body.email.trim().toLowerCase() !== user.email.toLowerCase()) {
          return yield* invalid("body.email", "Type your email address exactly to confirm");
        }
        yield* Effect.tryPromise({
          try: () =>
            createAuth(env).api.verifyPassword({ body: { password: body.password }, headers: request.headers }),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) =>
            error instanceof APIError
              ? Effect.fail(invalid("body.password", "That password is wrong"))
              : Effect.die(error),
          ),
        );
        const plan = yield* planFor(user.id);
        if (plan.blockers.length > 0) {
          return yield* new Conflict({
            message: `Make someone else an owner of ${plan.blockers.map((w) => w.name).join(", ")} first, or remove its other members.`,
          });
        }
        const id = yield* Db.use((db) =>
          db.run(async (d) => {
            const [row] = await d.select({ language: users.language }).from(users).where(eq(users.id, user.id));
            return requestDeletion(
              d,
              { id: user.id, email: user.email, language: row?.language ?? null },
              plan.deletes.map((w) => w.id),
            );
          }),
        ).pipe(Effect.orDie);
        kickDeletion(env, id);
        return Response.json(
          { deleting: true, workspaces: plan.deletes.length },
          { status: 202, headers: { "Cache-Control": "no-store" } },
        );
      }),
    ),
  );
