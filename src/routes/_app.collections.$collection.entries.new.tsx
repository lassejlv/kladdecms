import { createFileRoute, notFound } from "@tanstack/react-router";
import { EntryEditor } from "../components/entry-editor";
import { loadReferences } from "../lib/references";
import { useCollection, usePublicApi } from "./_app";

export const Route = createFileRoute("/_app/collections/$collection/entries/new")({
  head: () => ({ meta: [{ title: "New entry · kladdecms" }] }),
  loader: async ({ params, parentMatchPromise }) => {
    const collections = (await parentMatchPromise).loaderData?.collections ?? [];
    return {
      references: await loadReferences(
        collections.find((collection) => collection.slug === params.collection),
        collections,
      ),
    };
  },
  component: NewEntry,
});

function NewEntry() {
  const { collection: slug } = Route.useParams();
  const { references } = Route.useLoaderData();
  const collection = useCollection(slug);
  const apiBase = usePublicApi().base;
  if (!collection) throw notFound();
  return <EntryEditor key={collection.slug} collection={collection} references={references} apiBase={apiBase} />;
}
