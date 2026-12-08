import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { EmptyState } from "../components/empty";
import { FolderPlusIcon, PlusIcon } from "../components/icons";
import { BarTitle, PageBar } from "../components/page-bar";
import { buttonClass } from "../components/ui/button";
import { useI18n } from "../i18n/context";

export const Route = createFileRoute("/_app/")({
  loader: async ({ parentMatchPromise }) => {
    const first = (await parentMatchPromise).loaderData?.collections[0];
    if (first) throw redirect({ to: "/collections/$collection", params: { collection: first.slug } });
  },
  component: NoCollections,
});

function NoCollections() {
  const { t } = useI18n();
  return (
    <>
      <PageBar>
        <BarTitle>{t("nav.collections")}</BarTitle>
      </PageBar>
      <EmptyState
        page
        icon={FolderPlusIcon}
        title={t("collections.emptyTitle")}
        action={
          <Link to="/collections/new" className={buttonClass({ variant: "primary" })}>
            <PlusIcon />
            {t("nav.newCollection")}
          </Link>
        }
      >
        {t("collections.emptyBody")}
      </EmptyState>
    </>
  );
}
