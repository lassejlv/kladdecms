import { createFileRoute, notFound } from "@tanstack/react-router";
import { EntryEditor } from "../components/entry-editor";
import { api, signedIn } from "../lib/api";
import { loadReferences } from "../lib/references";
import { useCollection, usePublicApiBase } from "./_app";

export const Route = createFileRoute("/_app/collections/$collection/entries/$id")({
  loader: async ({ params, parentMatchPromise }) => {
    const entry = signedIn(api.entry(params.id)).catch((error) => {
      if (error?.status === 404) throw notFound();
      throw error;
    });
    const references = parentMatchPromise.then((parent) => {
      const collections = parent.loaderData?.collections ?? [];
      return loadReferences(
        collections.find((collection) => collection.slug === params.collection),
        collections,
      );
    });
    return { entry: await entry, references: await references };
  },
  component: EditEntry,
});

function EditEntry() {
  const { collection: slug } = Route.useParams();
  const { entry, references } = Route.useLoaderData();
  const collection = useCollection(slug);
  const apiBase = usePublicApiBase();
  if (!collection || entry.collection !== collection.slug) throw notFound();
  return <EntryEditor key={entry.id} collection={collection} entry={entry} references={references} apiBase={apiBase} />;
}
