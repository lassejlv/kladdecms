import { createFileRoute, Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthShell, authLink, FormError } from "../components/auth-shell";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";
import { ApiError, api } from "../lib/api";
import { errorText } from "../lib/errors";
import { useHydrated } from "../lib/use-hydrated";

export const Route = createFileRoute("/forgot-password")({
  head: pageTitle("auth.resetTitle"),
  component: ForgotPassword,
});

function ForgotPassword() {
  const hydrated = useHydrated();
  const { t, rich } = useI18n();
  const [pending, setPending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    setPending(true);
    setError(null);
    try {
      await api.requestPasswordReset(email, `${window.location.origin}/reset-password`);
      setSentTo(email);
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 404 ? t("auth.resetUnavailable") : errorText(cause, t));
    } finally {
      setPending(false);
    }
  };

  const back = (
    <Link to="/sign-in" className={authLink}>
      {t("auth.backToSignIn")}
    </Link>
  );

  if (sentTo) {
    return (
      <AuthShell
        title={t("auth.checkEmail")}
        lede={rich("auth.resetSent", { email: <span className="text-fg">{sentTo}</span> })}
        footer={back}
      >
        <p className="m-0 text-fg-muted">{t("auth.resetExpiry")}</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={t("auth.resetTitle")} lede={t("auth.resetLede")} footer={back}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label={t("auth.email")} htmlFor="email">
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            aria-invalid={error ? true : undefined}
          />
        </Field>
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" className="mt-1 w-full" loading={pending} disabled={!hydrated}>
          {t("auth.sendResetLink")}
        </Button>
      </form>
    </AuthShell>
  );
}
