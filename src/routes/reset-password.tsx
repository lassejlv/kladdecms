import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthShell, authLink, FormError } from "../components/auth-shell";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { ApiError, api } from "../lib/api";
import { useHydrated } from "../lib/use-hydrated";

export const Route = createFileRoute("/reset-password")({
  head: () => ({ meta: [{ title: "Choose a new password · kladdecms" }] }),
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
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!token || linkError) {
    return (
      <AuthShell
        title="This link has expired"
        lede="Reset links work once and expire after an hour."
        footer={
          <Link to="/sign-in" className={authLink}>
            Back to sign in
          </Link>
        }
      >
        <Link to="/forgot-password" className={`${authLink} self-start`}>
          Request a new link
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
      setError(cause instanceof ApiError ? cause.message : "Couldn't reach the server. Try again.");
      setPending(false);
    }
  };

  return (
    <AuthShell title="Choose a new password" lede="Use at least 8 characters.">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label="New password" htmlFor="password">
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
          Change password
        </Button>
      </form>
    </AuthShell>
  );
}
