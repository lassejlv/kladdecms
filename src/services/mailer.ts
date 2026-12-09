import { Context, Effect, Layer, Schema } from "effect";
import type { Translate } from "../i18n/translate";

export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export class MailFailed extends Schema.TaggedError<MailFailed>()("MailFailed", {
  code: Schema.String,
  message: Schema.String,
}) {}

/** Sends transactional mail. Production uses Cloudflare Email Sending; tests capture instead. */
export class Mailer extends Context.Service<
  Mailer,
  { readonly send: (mail: Mail) => Effect.Effect<void, MailFailed> }
>()("kladde/Mailer") {
  /** Cloudflare Email Sending through the Worker's `send_email` binding. */
  static readonly cloudflare = (binding: SendEmail, from: string) =>
    Layer.succeed(
      Mailer,
      Mailer.of({
        send: (mail) =>
          Effect.tryPromise({
            try: () =>
              binding.send({
                from: { email: from, name: "kladde" },
                to: mail.to,
                subject: mail.subject,
                text: mail.text,
                html: mail.html,
              }),
            catch: (error) =>
              new MailFailed({
                code: typeof error === "object" && error !== null && "code" in error ? String(error.code) : "unknown",
                message: error instanceof Error ? error.message : String(error),
              }),
          }).pipe(
            Effect.tap((result) => Effect.logInfo("Mail sent", result.messageId)),
            Effect.asVoid,
            Effect.withSpan("Mailer.send"),
          ),
      }),
    );

  /** No EMAIL binding or MAIL_FROM (a Deploy to Cloudflare instance): logs that the mail was not sent. */
  static readonly disabled = Layer.succeed(
    Mailer,
    Mailer.of({
      send: (mail) => Effect.logWarning("Mail is off (no EMAIL binding or MAIL_FROM), not sent", mail.subject),
    }),
  );

  /** Keeps mail in `outbox` instead of sending it. */
  static readonly capture = (outbox: Array<Mail>) =>
    Layer.succeed(
      Mailer,
      Mailer.of({
        send: (mail) =>
          Effect.sync(() => {
            outbox.push(mail);
          }),
      }),
    );
}

/** Mail kept by the capture transport (MAIL_TRANSPORT=capture), newest last. */
export const capturedMail: Array<Mail> = [];

const escapeHtml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const message = (
  to: string,
  subject: string,
  lines: ReadonlyArray<string>,
  action: { label: string; url: string } | { origin: string },
  ignore: string,
) => {
  const link = "label" in action ? action : undefined;
  const origin = "label" in action ? action.url : action.origin;
  return {
    to,
    subject,
    text: [...lines, ...(link ? ["", `${link.label}: ${link.url}`] : []), "", ignore].join("\n"),
    html: `<!doctype html><html><body style="font-family:system-ui,sans-serif;font-size:14px;line-height:20px;color:#191919"><p><img src="${escapeHtml(new URL("/email-mark.png", origin).href)}" width="32" height="32" alt="kladde" style="display:block;border:0"></p>${lines
      .map((line) => `<p>${escapeHtml(line)}</p>`)
      .join(
        "",
      )}${link ? `<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a></p>` : ""}<p style="color:#6b6b6b">${escapeHtml(ignore)}</p></body></html>`,
  };
};

export const verifyEmailMail = (to: string, url: string, t: Translate): Mail =>
  message(
    to,
    t("mail.verifySubject"),
    [t("mail.verifyBody")],
    { label: t("mail.verifyAction"), url },
    t("mail.ignore"),
  );

export const resetPasswordMail = (to: string, url: string, t: Translate): Mail =>
  message(to, t("mail.resetSubject"), [t("mail.resetBody")], { label: t("mail.resetAction"), url }, t("mail.ignore"));

export const invitationMail = (
  to: string,
  url: string,
  t: Translate,
  invite: { readonly inviter: string; readonly workspace: string; readonly days: number },
): Mail =>
  message(
    to,
    t("mail.inviteSubject", { inviter: invite.inviter, workspace: invite.workspace }),
    [t("mail.inviteBody", { workspace: invite.workspace }), t("mail.inviteExpires", { count: invite.days })],
    { label: t("mail.inviteAction"), url },
    t("mail.inviteIgnore"),
  );

/** Sent once an account deletion has finished: there is nothing left to link to. */
export const accountDeletedMail = (to: string, origin: string, t: Translate): Mail =>
  message(
    to,
    t("mail.deletedSubject"),
    [t("mail.deletedBody"), t("mail.deletedBackups")],
    { origin },
    t("mail.deletedFooter"),
  );
