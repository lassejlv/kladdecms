import { createFileRoute, Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthShell, authLink, FormError } from "../components/auth-shell";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { ApiError, api } from "../lib/api";
import { useHydrated } from "../lib/use-hydrated";

export const Route = createFileRoute("/forgot-password")({
  head: () => ({ meta: [{ title: "Reset your password · kladdecms" }] }),
  component: ForgotPassword,
});

function ForgotPassword() {
  const hydrated = useHydrated();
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
      setError(
        cause instanceof ApiError && cause.status === 404
          ? "Password reset isn't set up on this instance. Ask your admin."
          : cause instanceof ApiError
            ? cause.message
            : "Couldn't reach the server. Try again.",
      );
    } finally {
      setPending(false);
    }
  };

  const back = (
    <Link to="/sign-in" className={authLink}>
      Back to sign in
    </Link>
  );

  if (sentTo) {
    return (
      <AuthShell
        title="Check your email"
        lede={
          <>
            If <span className="text-fg">{sentTo}</span> has an account, a link to reset its password is on its way.
          </>
        }
        footer={back}
      >
        <p className="m-0 text-fg-muted">The link works once and expires after an hour.</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="Reset your password" lede="We'll email you a link to choose a new one." footer={back}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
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
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" className="mt-1 w-full" loading={pending} disabled={!hydrated}>
          Send reset link
        </Button>
      </form>
    </AuthShell>
  );
}
