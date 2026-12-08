import { createFileRoute, notFound } from "@tanstack/react-router";
import { EntryEditor } from "../components/entry-editor";
import { pageTitle } from "../i18n/head";
import { loadReferences } from "../lib/references";
import { useCollection, usePublicApiBase } from "./_app";

export const Route = createFileRoute("/_app/collections/$collection/entries/new")({
  head: pageTitle("editor.newEntry"),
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
  const apiBase = usePublicApiBase();
  if (!collection) throw notFound();
  return <EntryEditor key={collection.slug} collection={collection} references={references} apiBase={apiBase} />;
}
