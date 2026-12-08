import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { AuthShell, authLink } from "../components/auth-shell";
import { Button } from "../components/ui/button";
import { api } from "../lib/api";

export const Route = createFileRoute("/verify-email")({
  head: () => ({ meta: [{ title: "Check your email · kladdecms" }] }),
  validateSearch: (search: Record<string, unknown>): { email?: string } =>
    typeof search.email === "string" && search.email ? { email: search.email } : {},
  loaderDeps: ({ search }) => ({ email: search.email }),
  loader: async ({ deps }) => {
    const session = await api.authSession();
    if (session?.user.emailVerified) throw redirect({ to: "/" });
    return { email: session?.user.email ?? deps.email ?? null, signedIn: session !== null };
  },
  component: VerifyEmail,
});

function VerifyEmail() {
  const { email, signedIn } = Route.useLoaderData();
  const router = useRouter();
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");

  const resend = async () => {
    if (!email) return;
    setState("sending");
    try {
      await api.sendVerificationEmail(email, "/verified");
      setState("sent");
    } catch {
      setState("failed");
    }
  };

  const signOut = async () => {
    await api.signOut().catch(() => undefined);
    await router.navigate({ to: "/sign-in" });
  };

  return (
    <AuthShell
      title="Check your email"
      lede={
        email ? (
          <>
            We sent a link to <span className="text-fg">{email}</span>. Open it to verify your email and start.
          </>
        ) : (
          "Open the link we emailed you to verify your address and start."
        )
      }
      footer={
        signedIn ? (
          <button type="button" onClick={signOut} className={`${authLink} cursor-pointer border-0 bg-transparent p-0`}>
            Sign out
          </button>
        ) : (
          <Link to="/sign-in" className={authLink}>
            Back to sign in
          </Link>
        )
      }
    >
      <p className="m-0 text-fg-muted">
        {state === "sent"
          ? "We sent a new link. It can take a minute to arrive."
          : state === "failed"
            ? "Couldn't send the link. Try again in a moment."
            : "Nothing arrived after a minute? Check spam, or send a new link."}
      </p>
      {email ? (
        <Button onClick={resend} loading={state === "sending"} disabled={state === "sent"} className="w-full">
          {state === "sent" ? "Link sent" : "Resend the link"}
        </Button>
      ) : null}
    </AuthShell>
  );
}
