import { createServerFn } from "@tanstack/react-start";

/** Whether the visitor is signed in, and whether the first admin still has to be created. */
export const getSignInState = createServerFn().handler(async () => {
  const [{ env }, { getRequest }, { count }, schema, { databaseFor }, { createAuth }] = await Promise.all([
    import("cloudflare:workers"),
    import("@tanstack/react-start/server"),
    import("drizzle-orm"),
    import("../db/schema"),
    import("../services/db"),
    import("../services/auth"),
  ]);
  const [users, session] = await Promise.all([
    databaseFor(env).select({ count: count() }).from(schema.user),
    createAuth(env).api.getSession({ headers: getRequest().headers }),
  ]);
  return { needsAdmin: (users[0]?.count ?? 0) === 0, signedIn: session !== null };
});
