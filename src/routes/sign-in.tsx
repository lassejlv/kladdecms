import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthShell, authLink, FormError } from "../components/auth-shell";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { ApiError, api, isUnverified } from "../lib/api";
import { useHydrated } from "../lib/use-hydrated";
import { getSignInState } from "../server/session";

type Mode = "sign-in" | "sign-up";

export const Route = createFileRoute("/sign-in")({
  head: () => ({ meta: [{ title: "Sign in · kladdecms" }] }),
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
    } catch (cause) {
      if (isUnverified(cause)) {
        await router.navigate({ to: "/verify-email", search: { email } });
        return;
      }
      setError(cause instanceof ApiError ? cause.message : "Couldn't reach the server. Try again.");
      setPending(false);
    }
  };

  const title = signingUp ? (firstAdmin ? "Create the admin account" : "Create your account") : "Sign in to kladdecms";
  const lede = signingUp
    ? firstAdmin
      ? "The first account becomes the admin. Sign-up closes after it."
      : "You get your own workspace to start in."
    : reset
      ? "Your password is changed. Sign in with the new one."
      : "Use your email and password.";

  return (
    <AuthShell
      title={title}
      lede={lede}
      footer={
        signupOpen && !firstAdmin ? (
          <>
            {signingUp ? "Already have an account? " : "New to kladdecms? "}
            <Link to="/sign-in" search={signingUp ? {} : { mode: "sign-up" }} className={authLink}>
              {signingUp ? "Sign in" : "Create an account"}
            </Link>
          </>
        ) : undefined
      }
    >
      <form key={mode} onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {signingUp ? (
          <Field label="Name" htmlFor="name">
            <Input id="name" name="name" autoComplete="name" required />
          </Field>
        ) : null}
        <Field label="Email" htmlFor="email">
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            aria-invalid={error ? true : undefined}
          />
        </Field>
        <Field label="Password" htmlFor="password" help={signingUp ? "At least 8 characters." : undefined}>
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
            Forgot password?
          </Link>
        )}
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" className="mt-1 w-full" loading={pending} disabled={!hydrated}>
          {signingUp ? "Create account" : "Sign in"}
        </Button>
      </form>
    </AuthShell>
  );
}
