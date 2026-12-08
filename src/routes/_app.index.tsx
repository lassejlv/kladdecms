import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { Empty, inlineLink } from "../components/empty";
import { PlusIcon } from "../components/icons";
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
      <PageBar
        actions={
          <Link to="/collections/new" className={buttonClass({ variant: "primary" })}>
            <PlusIcon />
            New collection
          </Link>
        }
      >
        <BarTitle>Collections</BarTitle>
      </PageBar>
      <div className="grid flex-1 place-items-center">
        <Empty>
          No collections yet.{" "}
          <Link to="/collections/new" className={inlineLink}>
            Create the first one
          </Link>
        </Empty>
      </div>
    </>
  );
}
