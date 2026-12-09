import { createFileRoute, Link, rootRouteId, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { AuthShell, authLink, FormError } from "../components/auth-shell";
import { Button, buttonClass } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { useHydrated } from "../lib/use-hydrated";

export const Route = createFileRoute("/invite/$id")({
  head: pageTitle("invite.pageTitle"),
  loader: async ({ params }) => {
    const [invitation, session] = await Promise.all([
      api.invitation(params.id).catch(() => null),
      api.session().catch(() => null),
    ]);
    return { invitation, email: session?.user.email ?? null };
  },
  component: AcceptInvitation,
});

/**
 * The link in an invitation mail: join as the invited address, after creating an account (verified
 * by the link itself) or signing in. Signed in as someone else, it says so and offers to switch.
 */
function AcceptInvitation() {
  const { id } = Route.useParams();
  const { invitation, email } = Route.useLoaderData();
  const router = useRouter();
  const hydrated = useHydrated();
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (invitation?.status !== "pending") {
    const lede =
      invitation?.status === "expired"
        ? t("invite.expired")
        : invitation?.status === "accepted"
          ? t("invite.accepted")
          : t("invite.invalid");
    return (
      <AuthShell title={t("invite.unavailableTitle")} lede={lede}>
        <Link to="/" className={buttonClass({ variant: "primary" }, "w-full")}>
          {t("auth.continue")}
        </Link>
      </AuthShell>
    );
  }

  const enter = async (workspaceId: string) => {
    await api.setActiveWorkspace(workspaceId).catch(() => undefined);
    await router.navigate({ to: "/" });
    await router.invalidate({ filter: (match) => match.routeId === rootRouteId, sync: true });
  };

  const attempt = async (action: () => Promise<void>) => {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(errorText(cause, t));
      setPending(false);
    }
  };

  const accept = () => attempt(async () => enter((await api.acceptInvitation(id)).workspaceId));

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    return attempt(async () => {
      if (invitation.hasAccount) {
        await api.signIn(invitation.email, password);
        await enter((await api.acceptInvitation(id)).workspaceId);
      } else {
        const name = String(form.get("name") ?? "").trim();
        await enter((await api.signUpInvited(id, name, password)).workspaceId);
      }
    });
  };

  const switchAccount = async () => {
    await api.signOut().catch(() => undefined);
    await router.invalidate({ sync: true });
  };

  const title = t("invite.title", { workspace: invitation.workspace.name });
  const lede = t(invitation.role === "member" ? "invite.ledeMember" : "invite.ledeAdmin", {
    name: invitation.invitedBy ?? invitation.workspace.name,
  });

  if (email && email.toLowerCase() === invitation.email.toLowerCase()) {
    return (
      <AuthShell title={title} lede={lede}>
        {error ? <FormError>{error}</FormError> : null}
        <Button variant="primary" className="w-full" loading={pending} disabled={!hydrated} onClick={accept}>
          {t("invite.join")}
        </Button>
      </AuthShell>
    );
  }

  if (email) {
    return (
      <AuthShell title={title} lede={t("invite.otherAccount", { invited: invitation.email, current: email })}>
        <Button variant="primary" className="w-full" disabled={!hydrated} onClick={switchAccount}>
          {t("invite.switchAccount")}
        </Button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title={title}
      lede={lede}
      footer={
        invitation.hasAccount ? (
          <Link to="/forgot-password" className={authLink}>
            {t("auth.forgotPassword")}
          </Link>
        ) : undefined
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label={t("auth.email")} htmlFor="email">
          <Input id="email" name="email" type="email" value={invitation.email} readOnly autoComplete="email" />
        </Field>
        {invitation.hasAccount ? null : (
          <Field label={t("auth.name")} htmlFor="name">
            <Input id="name" name="name" autoComplete="name" required />
          </Field>
        )}
        <Field
          label={t("auth.password")}
          htmlFor="password"
          help={invitation.hasAccount ? undefined : t("auth.passwordHelp")}
        >
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete={invitation.hasAccount ? "current-password" : "new-password"}
            required
            aria-invalid={error ? true : undefined}
          />
        </Field>
        {error ? <FormError>{error}</FormError> : null}
        <Button type="submit" variant="primary" className="mt-1 w-full" loading={pending} disabled={!hydrated}>
          {invitation.hasAccount ? t("invite.signInAndJoin") : t("invite.createAndJoin")}
        </Button>
      </form>
    </AuthShell>
  );
}
