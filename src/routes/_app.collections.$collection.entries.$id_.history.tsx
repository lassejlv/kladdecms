import { createFileRoute, Link, notFound, useNavigate } from "@tanstack/react-router";
import { HistoryView } from "../components/history";
import { ChevronRightIcon } from "../components/icons";
import { useI18n } from "../i18n/context";
import { api, signedIn } from "../lib/api";
import { entryTitle } from "../lib/entry";
import { useCollection, useVersionControl } from "./_app";

export const Route = createFileRoute("/_app/collections/$collection/entries/$id_/history")({
  validateSearch: (search: Record<string, unknown>): { commit?: string } =>
    typeof search.commit === "string" ? { commit: search.commit } : {},
  loader: async ({ params }) => ({
    entry: await signedIn(api.entry(params.id)).catch((error) => {
      if (error?.status === 404) throw notFound();
      throw error;
    }),
  }),
  component: EntryHistory,
});

function EntryHistory() {
  const { collection: slug, id } = Route.useParams();
  const { commit } = Route.useSearch();
  const { entry } = Route.useLoaderData();
  const collection = useCollection(slug);
  if (!useVersionControl()) throw notFound();
  const navigate = useNavigate();
  const { t } = useI18n();
  if (!collection || entry.collection !== collection.slug) throw notFound();
  return (
    <HistoryView
      key={entry.id}
      kind="entry"
      initial={commit}
      fields={collection.fields}
      crumbs={
        <>
          <Link
            to="/collections/$collection"
            params={{ collection: slug }}
            className="min-w-0 max-w-[30%] truncate text-fg-muted no-underline hover:text-fg"
          >
            {collection.name}
          </Link>
          <ChevronRightIcon className="size-3.5 shrink-0 text-fg-icon" />
          <Link
            to="/collections/$collection/entries/$id"
            params={{ collection: slug, id }}
            className="min-w-0 max-w-[40%] truncate text-fg-muted no-underline hover:text-fg"
          >
            {entryTitle(entry, collection)}
          </Link>
        </>
      }
      load={(cursor) => api.entryCommits(id, { cursor })}
      restore={async (version) => {
        await api.restoreEntry(id, version.id);
        await navigate({ to: "/collections/$collection/entries/$id", params: { collection: slug, id } });
      }}
      restoreBody={t(entry.status === "published" ? "history.restorePublishedBody" : "history.restoreEntryBody")}
    />
  );
}
