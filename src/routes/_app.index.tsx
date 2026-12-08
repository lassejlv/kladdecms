import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { EmptyState } from "../components/empty";
import { FolderPlusIcon, PlusIcon } from "../components/icons";
import { BarTitle, PageBar } from "../components/page-bar";
import { buttonClass } from "../components/ui/button";

export const Route = createFileRoute("/_app/")({
  loader: async ({ parentMatchPromise }) => {
    const first = (await parentMatchPromise).loaderData?.collections[0];
    if (first) throw redirect({ to: "/collections/$collection", params: { collection: first.slug } });
  },
  component: NoCollections,
});

function NoCollections() {
  return (
    <>
      <PageBar>
        <BarTitle>Collections</BarTitle>
      </PageBar>
      <EmptyState
        page
        icon={FolderPlusIcon}
        title="No collections yet"
        action={
          <Link to="/collections/new" className={buttonClass({ variant: "primary" })}>
            <PlusIcon />
            New collection
          </Link>
        }
      >
        A collection is a type of content, like articles or authors. Create one to start adding entries.
      </EmptyState>
    </>
  );
}
