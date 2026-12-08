import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthShell, authLink, FormError } from "../components/auth-shell";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { useHydrated } from "../lib/use-hydrated";

export const Route = createFileRoute("/reset-password")({
  head: pageTitle("auth.newPasswordTitle"),
  validateSearch: (search: Record<string, unknown>): { token?: string; error?: string } => ({
    ...(typeof search.token === "string" && search.token ? { token: search.token } : {}),
    ...(typeof search.error === "string" ? { error: search.error } : {}),
  }),
  component: ResetPassword,
});

function ResetPassword() {
  const { token, error: linkError } = Route.useSearch();
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!token || linkError) {
    return (
      <AuthShell
        title={t("auth.linkExpired")}
        lede={t("auth.resetLinkExpired")}
        footer={
          <Link to="/sign-in" className={authLink}>
            {t("auth.backToSignIn")}
          </Link>
        }
      >
        <Link to="/forgot-password" className={`${authLink} self-start`}>
          {t("auth.requestNewLink")}
        </Link>
      </AuthShell>
    );
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const password = String(new FormData(event.currentTarget).get("password") ?? "");
    setPending(true);
    setError(null);
    try {
      await api.resetPassword(token, password);
      await navigate({ to: "/sign-in", search: { reset: true } });
    } catch (cause) {
      setError(errorText(cause, t));
      setPending(false);
    }
  };

  return (
    <AuthShell title={t("auth.newPasswordTitle")} lede={t("auth.passwordRule")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label={t("auth.newPassword")} htmlFor="password">
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            aria-invalid={error ? true : undefined}
          />
        </Field>
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" className="mt-1 w-full" loading={pending} disabled={!hydrated}>
          {t("auth.changePassword")}
        </Button>
      </form>
    </AuthShell>
  );
}
