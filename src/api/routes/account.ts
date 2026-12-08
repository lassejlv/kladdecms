import { Effect } from "effect";
import { Hono } from "hono";
import { Auth } from "../../services/auth";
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
        const workspaces = yield* auth.workspaces(user.id);
        return {
          user: { id: user.id, email: user.email, name: user.name, isInstanceAdmin: user.isInstanceAdmin },
          workspaces,
          activeWorkspaceId: workspaceId,
        };
      }),
    ),
  );
