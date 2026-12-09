import { Effect } from "effect";
import { Hono } from "hono";
import { Auth } from "../../services/auth";
import { Billing } from "../../services/billing";
import { type AppEnv, handler } from "../handler";

/** Instance and account routes: what the admin UI needs before it knows a workspace. */
export const account = new Hono<AppEnv>()
  .get(
    "/instance",
    handler({ access: "public" }, () => Auth.use((auth) => auth.instance)),
  )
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
  );
