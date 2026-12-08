import { Context, Effect, Layer, Schema } from "effect";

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
  action: { label: string; url: string },
) => ({
  to,
  subject,
  text: [...lines, "", `${action.label}: ${action.url}`, "", "If you did not ask for this, ignore this email."].join(
    "\n",
  ),
  html: `<!doctype html><html><body style="font-family:system-ui,sans-serif;font-size:14px;line-height:20px;color:#191919">${lines
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join(
      "",
    )}<p><a href="${escapeHtml(action.url)}">${escapeHtml(action.label)}</a></p><p style="color:#6b6b6b">If you did not ask for this, ignore this email.</p></body></html>`,
});

export const verifyEmailMail = (to: string, url: string): Mail =>
  message(to, "Verify your email for kladde", ["Confirm this address to start using your kladde workspace."], {
    label: "Verify email",
    url,
  });

export const resetPasswordMail = (to: string, url: string): Mail =>
  message(to, "Reset your kladde password", ["Someone asked to reset the password for this address."], {
    label: "Choose a new password",
    url,
  });
