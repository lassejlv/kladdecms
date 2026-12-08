import { createFileRoute, Link, redirect, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { AuthShell, authLink } from "../components/auth-shell";
import { Button } from "../components/ui/button";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";
import { api } from "../lib/api";

export const Route = createFileRoute("/verify-email")({
  head: pageTitle("auth.checkEmail"),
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
  const { t, rich } = useI18n();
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
      title={t("auth.checkEmail")}
      lede={
        email ? rich("auth.verifySentTo", { email: <span className="text-fg">{email}</span> }) : t("auth.verifySent")
      }
      footer={
        signedIn ? (
          <button type="button" onClick={signOut} className={`${authLink} cursor-pointer border-0 bg-transparent p-0`}>
            {t("auth.signOut")}
          </button>
        ) : (
          <Link to="/sign-in" className={authLink}>
            {t("auth.backToSignIn")}
          </Link>
        )
      }
    >
      <p className="m-0 text-fg-muted">
        {state === "sent"
          ? t("auth.verifyResent")
          : state === "failed"
            ? t("auth.verifyResendFailed")
            : t("auth.verifyNothingArrived")}
      </p>
      {email ? (
        <Button onClick={resend} loading={state === "sending"} disabled={state === "sent"} className="w-full">
          {state === "sent" ? t("auth.linkSent") : t("auth.resendLink")}
        </Button>
      ) : null}
    </AuthShell>
  );
}
