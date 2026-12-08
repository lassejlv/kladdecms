import { createFileRoute, notFound } from "@tanstack/react-router";
import { EntryEditor } from "../components/entry-editor";
import { api, signedIn } from "../lib/api";
import { loadMedia, loadReferences } from "../lib/references";
import { useCollection, usePublicApi, useVersionControl } from "./_app";

export const Route = createFileRoute("/_app/collections/$collection/entries/$id")({
  loader: async ({ params, parentMatchPromise }) => {
    const entry = signedIn(api.entry(params.id)).catch((error) => {
      if (error?.status === 404) throw notFound();
      throw error;
    });
    const collections = parentMatchPromise.then((parent) => parent.loaderData?.collections ?? []);
    const collection = collections.then((all) => all.find((candidate) => candidate.slug === params.collection));
    const references = Promise.all([collection, collections]).then(([current, all]) => loadReferences(current, all));
    const media = Promise.all([collection, entry]).then(([current, loaded]) => loadMedia(current, loaded));
    return { entry: await entry, references: await references, media: await media };
  },
  component: EditEntry,
});

function EditEntry() {
  const { collection: slug } = Route.useParams();
  const { entry, references, media } = Route.useLoaderData();
  const collection = useCollection(slug);
  const apiBase = usePublicApi().base;
  const versionControl = useVersionControl();
  if (!collection || entry.collection !== collection.slug) throw notFound();
  return (
    <EntryEditor
      history={versionControl}
      key={entry.id}
      collection={collection}
      entry={entry}
      references={references}
      media={media}
      apiBase={apiBase}
    />
  );
}
