import { createFileRoute } from "@tanstack/react-router";
import { AuthShell } from "../components/auth-shell";
import { buttonClass } from "../components/ui/button";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";

export const Route = createFileRoute("/account-deleted")({
  head: pageTitle("deletion.doneTitle"),
  component: AccountDeleted,
});

/** Where a deleted account lands: already signed out everywhere, with the rest finishing in the background. */
function AccountDeleted() {
  const { t } = useI18n();
  return (
    <AuthShell title={t("deletion.doneTitle")} lede={t("deletion.doneLede")}>
      <a href="https://kladdecms.com" className={buttonClass({ variant: "primary" }, "w-full")}>
        {t("deletion.doneHome")}
      </a>
    </AuthShell>
  );
}
