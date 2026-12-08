import { createFileRoute, Link } from "@tanstack/react-router";
import { AuthShell, authLink } from "../components/auth-shell";
import { buttonClass } from "../components/ui/button";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";

export const Route = createFileRoute("/verified")({
  head: pageTitle("auth.verifiedTitle"),
  validateSearch: (search: Record<string, unknown>): { error?: string } =>
    typeof search.error === "string" ? { error: search.error } : {},
  component: Verified,
});

function Verified() {
  const { error } = Route.useSearch();
  const { t } = useI18n();
  if (error) {
    return (
      <AuthShell title={t("auth.linkExpired")} lede={t("auth.verifyLinkExpired")}>
        <Link to="/sign-in" className={buttonClass({ variant: "primary" }, "w-full")}>
          {t("auth.backToSignIn")}
        </Link>
      </AuthShell>
    );
  }
  return (
    <AuthShell
      title={t("auth.verifiedTitle")}
      lede={t("auth.verifiedLede")}
      footer={
        <Link to="/sign-in" className={authLink}>
          {t("auth.otherAccount")}
        </Link>
      }
    >
      <Link to="/" className={buttonClass({ variant: "primary" }, "w-full")}>
        {t("auth.continue")}
      </Link>
    </AuthShell>
  );
}
