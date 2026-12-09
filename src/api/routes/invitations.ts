import { APIError } from "better-auth/api";
import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { Auth, createInvitedAccount, signInHeaders } from "../../services/auth";
import { Db } from "../../services/db";
import { acceptInvitation, invitationDetails, pendingInvitation } from "../../services/members";
import { Conflict, NotFound, ValidationFailed } from "../errors";
import { type AppEnv, handler } from "../handler";

const IdParams = Schema.Struct({ id: Schema.String });
const InvitedSignUp = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  password: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(128)),
});

/** Better Auth's refusals (a weak password) as our validation error; anything else is a defect. */
const fromAuth = (error: unknown) =>
  error instanceof APIError
    ? Effect.fail(
        new ValidationFailed({ message: error.message, issues: [{ path: "body.password", message: error.message }] }),
      )
    : Effect.die(error);

/** The invitation page: details for whoever holds the link, then accept (signed in) or create the account. */
export const invitationRoutes = new Hono<AppEnv>()
  .get(
    "/:id",
    handler({ access: "public", params: IdParams }, ({ params }) =>
      Db.use((db) => db.run((d) => invitationDetails(d, params.id))).pipe(
        Effect.orDie,
        Effect.flatMap((details) =>
          details ? Effect.succeed(details) : Effect.fail(new NotFound({ message: "This invitation doesn't exist" })),
        ),
      ),
    ),
  )
  .post(
    "/:id/accept",
    handler({ access: "user", params: IdParams }, ({ params }) =>
      Effect.gen(function* () {
        const user = yield* Auth.use((auth) => auth.requireUser);
        return yield* acceptInvitation(params.id, user);
      }),
    ),
  )
  .post(
    "/:id/sign-up",
    handler({ access: "public", params: IdParams, body: InvitedSignUp }, ({ params, body, request, env }) =>
      Effect.gen(function* () {
        const invitation = yield* pendingInvitation(params.id);
        if (invitation.hasAccount) {
          return yield* new Conflict({
            message: `There's already an account for ${invitation.email}. Sign in to accept the invitation.`,
          });
        }
        const account = yield* Effect.tryPromise({
          try: () => createInvitedAccount(env, { email: invitation.email, ...body }),
          catch: (error) => error,
        }).pipe(Effect.catch(fromAuth));
        const joined = yield* acceptInvitation(params.id, account);
        const headers = yield* Effect.tryPromise({
          try: () => signInHeaders(env, request, invitation.email, body.password),
          catch: (error) => error,
        }).pipe(Effect.catch(fromAuth));
        const response = Response.json(joined, { status: 201, headers: { "Cache-Control": "no-store" } });
        for (const cookie of headers.getSetCookie()) response.headers.append("Set-Cookie", cookie);
        return response;
      }),
    ),
  );
