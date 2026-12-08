import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { ApiError, api } from "../lib/api";
import { useHydrated } from "../lib/use-hydrated";
import { getSignInState } from "../server/session";

export const Route = createFileRoute("/sign-in")({
  head: () => ({ meta: [{ title: "Sign in · kladdecms" }] }),
  loader: async () => {
    const state = await getSignInState();
    if (state.signedIn) throw redirect({ to: "/" });
    return state;
  },
  component: SignIn,
});

function SignIn() {
  const { needsAdmin } = Route.useLoaderData();
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hydrated = useHydrated();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    setPending(true);
    setError(null);
    try {
      if (needsAdmin) await api.signUp(String(form.get("name") ?? "").trim(), email, password);
      else await api.signIn(email, password);
      await router.navigate({ to: "/" });
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Couldn't reach the server. Try again.");
      setPending(false);
    }
  };

  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="flex w-full max-w-[360px] flex-col gap-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="grid size-9 place-items-center rounded-control bg-fg font-medium text-ground text-base">
            k
          </span>
          <div>
            <h1 className="m-0 font-medium text-xl tracking-tight">
              {needsAdmin ? "Create the admin account" : "Sign in to kladdecms"}
            </h1>
            <p className="m-0 mt-1 text-fg-muted">
              {needsAdmin
                ? "The first account becomes the admin. Sign-up closes after it."
                : "Use your admin email and password."}
            </p>
          </div>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4 rounded-shell bg-panel p-6 shadow-panel" noValidate>
          {needsAdmin ? (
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
          <Field label="Password" htmlFor="password" help={needsAdmin ? "At least 8 characters." : undefined}>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete={needsAdmin ? "new-password" : "current-password"}
              required
              aria-invalid={error ? true : undefined}
            />
          </Field>
          {error ? (
            <p role="alert" className="m-0 text-danger text-xs">
              {error}
            </p>
          ) : null}
          <Button type="submit" variant="primary" className="mt-1 w-full" loading={pending} disabled={!hydrated}>
            {needsAdmin ? "Create account" : "Sign in"}
          </Button>
        </form>
      </div>
    </main>
  );
}
