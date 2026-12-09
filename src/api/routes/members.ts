import { Effect, Schema } from "effect";
import { Hono } from "hono";
import { mailEnabled, sendMail, translatorFor } from "../../services/auth";
import { invitationMail } from "../../services/mailer";
import { ChangeRole, INVITATION_DAYS, InviteMember, Members } from "../../services/members";
import { type AppEnv, handler } from "../handler";

const IdParams = Schema.Struct({ id: Schema.String });

/** Settings → Members: the active workspace's people and pending invitations. */
export const memberRoutes = new Hono<AppEnv>()
  .get(
    "/",
    handler({}, () => Members.use((members) => members.list)),
  )
  .post(
    "/invitations",
    handler({ body: InviteMember, status: 201 }, ({ body, request, env }) =>
      Effect.gen(function* () {
        const sent = yield* Members.use((members) => members.invite(body));
        const { invitation } = sent;
        // The invitation stands without mail (none configured, or sending failed): admins copy its link from the list.
        const emailSent = yield* Effect.promise(async () => {
          if (!mailEnabled(env)) return false;
          const t = await translatorFor({ email: invitation.email, language: sent.language }, request);
          const mail = invitationMail(invitation.email, invitation.url, t, {
            inviter: sent.inviterName,
            workspace: sent.workspaceName,
            days: INVITATION_DAYS,
          });
          return sendMail(env, mail).then(
            () => true,
            () => false,
          );
        });
        return { ...invitation, emailSent };
      }),
    ),
  )
  .delete(
    "/invitations/:id",
    handler({ params: IdParams }, ({ params }) => Members.use((members) => members.revoke(params.id))),
  )
  .post(
    "/leave",
    handler({}, () => Members.use((members) => members.leave)),
  )
  .patch(
    "/:id",
    handler({ params: IdParams, body: ChangeRole }, ({ params, body }) =>
      Members.use((members) => members.changeRole(params.id, body.role)),
    ),
  )
  .delete(
    "/:id",
    handler({ params: IdParams }, ({ params }) => Members.use((members) => members.remove(params.id))),
  );
