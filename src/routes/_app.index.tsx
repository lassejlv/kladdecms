import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { EmptyState } from "../components/empty";
import { FolderPlusIcon, PlusIcon } from "../components/icons";
import { BarTitle, PageBar } from "../components/page-bar";
import { buttonClass } from "../components/ui/button";
import { useI18n } from "../i18n/context";
import { useCanEditSchema } from "./_app";

export const Route = createFileRoute("/_app/")({
  loader: async ({ parentMatchPromise }) => {
    const first = (await parentMatchPromise).loaderData?.collections[0];
    if (first) throw redirect({ to: "/collections/$collection", params: { collection: first.slug } });
  },
  component: NoCollections,
});

function NoCollections() {
  const { t } = useI18n();
  const canEditSchema = useCanEditSchema();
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
          canEditSchema ? (
            <Link to="/collections/new" className={buttonClass({ variant: "primary" })}>
              <PlusIcon />
              {t("nav.newCollection")}
            </Link>
          ) : undefined
        }
      >
        {canEditSchema ? t("collections.emptyBody") : t("members.emptyCollectionsMember")}
      </EmptyState>
    </>
  );
}
