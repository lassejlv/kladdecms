import { createFileRoute, Link, redirect, rootRouteId, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthShell, authLink, FormError } from "../components/auth-shell";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";
import { api, isUnverified } from "../lib/api";
import { errorText } from "../lib/errors";
import { useHydrated } from "../lib/use-hydrated";
import { getSignInState } from "../server/session";

type Mode = "sign-in" | "sign-up";

export const Route = createFileRoute("/sign-in")({
  head: pageTitle("auth.signIn"),
  validateSearch: (search: Record<string, unknown>): { mode?: Mode; reset?: boolean } => ({
    ...(search.mode === "sign-up" || search.mode === "sign-in" ? { mode: search.mode } : {}),
    ...(search.reset === true || search.reset === "true" ? { reset: true } : {}),
  }),
  loaderDeps: ({ search }) => ({ mode: search.mode }),
  loader: async ({ deps }) => {
    const [state, instance] = await Promise.all([getSignInState(), api.instance()]);
    if (state.signedIn) throw redirect({ to: "/" });
    const cloud = instance?.cloud === true;
    const signupOpen = instance ? instance.signupOpen : state.needsAdmin;
    const firstAdmin = state.needsAdmin && !cloud;
    const mode: Mode =
      signupOpen && (deps.mode === "sign-up" || (deps.mode === undefined && firstAdmin)) ? "sign-up" : "sign-in";
    return { mode, signupOpen, firstAdmin };
  },
  component: SignIn,
});

function SignIn() {
  const { mode, signupOpen, firstAdmin } = Route.useLoaderData();
  const { reset } = Route.useSearch();
  const router = useRouter();
  const hydrated = useHydrated();
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signingUp = mode === "sign-up";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    setPending(true);
    setError(null);
    try {
      if (signingUp) {
        const result = await api.signUp(String(form.get("name") ?? "").trim(), email, password);
        if (!result?.token) {
          await router.navigate({ to: "/verify-email", search: { email } });
          return;
        }
      } else {
        await api.signIn(email, password);
      }
      await router.navigate({ to: "/" });
      await router.invalidate({ filter: (match) => match.routeId === rootRouteId, sync: true });
    } catch (cause) {
      if (isUnverified(cause)) {
        await router.navigate({ to: "/verify-email", search: { email } });
        return;
      }
      setError(errorText(cause, t));
      setPending(false);
    }
  };

  const title = signingUp
    ? firstAdmin
      ? t("auth.createAdminTitle")
      : t("auth.createAccountTitle")
    : t("auth.signInTitle");
  const lede = signingUp
    ? firstAdmin
      ? t("auth.createAdminLede")
      : t("auth.createAccountLede")
    : reset
      ? t("auth.passwordChangedLede")
      : t("auth.signInLede");

  return (
    <AuthShell
      title={title}
      lede={lede}
      footer={
        signupOpen && !firstAdmin ? (
          <>
            {signingUp ? t("auth.haveAccount") : t("auth.newHere")}{" "}
            <Link to="/sign-in" search={signingUp ? {} : { mode: "sign-up" }} className={authLink}>
              {signingUp ? t("auth.signIn") : t("auth.createAnAccount")}
            </Link>
          </>
        ) : undefined
      }
    >
      <form key={mode} onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {signingUp ? (
          <Field label={t("auth.name")} htmlFor="name">
            <Input id="name" name="name" autoComplete="name" required />
          </Field>
        ) : null}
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
        <Field label={t("auth.password")} htmlFor="password" help={signingUp ? t("auth.passwordHelp") : undefined}>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete={signingUp ? "new-password" : "current-password"}
            required
            aria-invalid={error ? true : undefined}
          />
        </Field>
        {signingUp ? null : (
          <Link to="/forgot-password" className={`${authLink} -mt-2 self-start text-xs`}>
            {t("auth.forgotPassword")}
          </Link>
        )}
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" className="mt-1 w-full" loading={pending} disabled={!hydrated}>
          {signingUp ? t("auth.createAccount") : t("auth.signIn")}
        </Button>
      </form>
    </AuthShell>
  );
}
