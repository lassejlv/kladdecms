import { createFileRoute, Link, notFound, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Empty, inlineLink } from "../components/empty";
import { LayersIcon, PlusIcon } from "../components/icons";
import { BarTitle, PageBar } from "../components/page-bar";
import { StatusBadge } from "../components/ui/badge";
import { Button, buttonClass } from "../components/ui/button";
import { Segmented, SegmentedLink } from "../components/ui/segmented";
import { api, type Collection, type Entry, type EntryStatus, type Page, signedIn } from "../lib/api";
import { cn } from "../lib/cn";
import { entryTitle } from "../lib/entry";
import { timeAgo } from "../lib/text";
import { useCollection } from "./_app";

const statuses = ["draft", "published"] as const;

const cardCells = cn(
  "[&_tbody_td]:border-line [&_tbody_td]:border-t [&_tbody_td]:bg-raised [&_tbody_td]:transition-colors",
  "[&_tbody_tr:last-child_td]:border-b [&_tbody_td:first-child]:border-l [&_tbody_td:last-child]:border-r",
  "[&_tbody_tr:first-child_td:first-child]:rounded-tl-[calc(var(--r-shell)-3px)] [&_tbody_tr:first-child_td:last-child]:rounded-tr-[calc(var(--r-shell)-3px)]",
  "[&_tbody_tr:last-child_td:first-child]:rounded-bl-[calc(var(--r-shell)-3px)] [&_tbody_tr:last-child_td:last-child]:rounded-br-[calc(var(--r-shell)-3px)]",
);

export const Route = createFileRoute("/_app/collections/$collection/")({
  validateSearch: (search: Record<string, unknown>): { status?: EntryStatus } =>
    statuses.includes(search.status as EntryStatus) ? { status: search.status as EntryStatus } : {},
  loaderDeps: ({ search }) => ({ status: search.status }),
  loader: ({ params, deps }) =>
    signedIn(api.entries(params.collection, deps.status ? { status: deps.status } : {})).catch((error) => {
      if (error?.status === 404) throw notFound();
      throw error;
    }),
  component: CollectionPage,
});

function CollectionPage() {
  const params = Route.useParams();
  const collection = useCollection(params.collection);
  const page = Route.useLoaderData();
  const { status } = Route.useSearch();
  if (!collection) return <Empty>This collection doesn't exist.</Empty>;

  return (
    <>
      <PageBar
        actions={
          <>
            <Link
              to="/collections/$collection/schema"
              params={{ collection: collection.slug }}
              className={buttonClass({ variant: "neutral" })}
            >
              <LayersIcon />
              Schema
            </Link>
            <Link
              to="/collections/$collection/entries/new"
              params={{ collection: collection.slug }}
              className={buttonClass({ variant: "primary" })}
            >
              <PlusIcon />
              New entry
            </Link>
          </>
        }
      >
        <BarTitle>{collection.name}</BarTitle>
      </PageBar>
      <div className="flex items-center gap-2 px-4 pt-4 pb-3">
        <Segmented label="Filter by status">
          <SegmentedLink to="." search={{}} active={!status}>
            All
          </SegmentedLink>
          <SegmentedLink to="." search={{ status: "draft" }} active={status === "draft"}>
            Drafts
          </SegmentedLink>
          <SegmentedLink to="." search={{ status: "published" }} active={status === "published"}>
            Published
          </SegmentedLink>
        </Segmented>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <EntriesTable collection={collection} first={page} status={status} />
      </div>
    </>
  );
}

function EntriesTable({
  collection,
  first,
  status,
}: {
  readonly collection: Collection;
  readonly first: Page<Entry>;
  readonly status: EntryStatus | undefined;
}) {
  const navigate = useNavigate();
  const [rows, setRows] = useState(first.data);
  const [cursor, setCursor] = useState(first.nextCursor);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRows(first.data);
    setCursor(first.nextCursor);
    setError(null);
  }, [first]);

  const loadMore = async () => {
    if (!cursor) return;
    setLoading(true);
    try {
      const next = await api.entries(collection.slug, { cursor, ...(status ? { status } : {}) });
      setRows((current) => [...current, ...next.data]);
      setCursor(next.nextCursor);
      setError(null);
    } catch {
      setError("Couldn't load more entries.");
    } finally {
      setLoading(false);
    }
  };

  const open = (entry: Entry) =>
    navigate({ to: "/collections/$collection/entries/$id", params: { collection: collection.slug, id: entry.id } });

  return (
    <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
      <div className="overflow-x-auto">
        <table className={cn("w-full table-fixed border-separate border-spacing-0 tabular-nums", cardCells)}>
          <thead>
            <tr className="text-left text-fg-muted">
              <th className="h-10 px-4 font-normal">Title</th>
              <th className="h-10 w-36 px-4 font-normal">Status</th>
              <th className="h-10 w-36 px-4 text-right font-normal">Updated</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={3}>
                  <Empty>
                    {status === "draft" ? (
                      "No drafts."
                    ) : status === "published" ? (
                      "Nothing is published yet."
                    ) : (
                      <>
                        No entries yet.{" "}
                        <Link
                          to="/collections/$collection/entries/new"
                          params={{ collection: collection.slug }}
                          className={inlineLink}
                        >
                          Create the first one
                        </Link>
                      </>
                    )}
                  </Empty>
                </td>
              </tr>
            ) : (
              rows.map((entry) => (
                <tr key={entry.id} onClick={() => open(entry)} className="group cursor-pointer">
                  <td className="h-12 truncate px-4 group-hover:bg-[color-mix(in_oklab,var(--raised),var(--fg)_4%)]">
                    <Link
                      to="/collections/$collection/entries/$id"
                      params={{ collection: collection.slug, id: entry.id }}
                      className="font-medium text-fg no-underline focus-visible:underline"
                      onClick={(event) => event.stopPropagation()}
                    >
                      {entryTitle(entry, collection)}
                    </Link>
                  </td>
                  <td className="h-12 px-4 group-hover:bg-[color-mix(in_oklab,var(--raised),var(--fg)_4%)]">
                    <StatusBadge status={entry.status} />
                  </td>
                  <td className="h-12 truncate px-4 text-right text-fg-muted group-hover:bg-[color-mix(in_oklab,var(--raised),var(--fg)_4%)]">
                    <time dateTime={entry.updatedAt} title={new Date(entry.updatedAt).toLocaleString("en")}>
                      {timeAgo(entry.updatedAt)}
                    </time>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {rows.length > 0 ? (
        <div className="flex min-h-11 items-center justify-between gap-3 py-1.5 pr-2 pl-3.5">
          <span className={error ? "text-danger text-xs" : "text-fg-muted text-xs"}>
            {error ?? `${rows.length} ${rows.length === 1 ? "entry" : "entries"}${cursor ? " shown" : ""}`}
          </span>
          {cursor ? (
            <Button size="sm" onClick={loadMore} loading={loading}>
              Load more
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
