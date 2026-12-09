import { createFileRoute, Link, notFound, useNavigate } from "@tanstack/react-router";
import { Empty, EmptyState } from "../components/empty";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  FilePlusIcon,
  LayersIcon,
  MoreHorizontalIcon,
  PlusIcon,
} from "../components/icons";
import { BarTitle, PageBar } from "../components/page-bar";
import { StatusBadge } from "../components/ui/badge";
import { Button, buttonClass } from "../components/ui/button";
import { Menu, MenuItem } from "../components/ui/menu";
import { Select } from "../components/ui/select";
import { useI18n } from "../i18n/context";
import { api, type EntryStatus, signedIn } from "../lib/api";
import { cn } from "../lib/cn";
import { entryTitle } from "../lib/entry";
import { formatDateTime, timeAgo } from "../lib/text";
import { useCanEditSchema, useCollection } from "./_app";

const pageSize = 25;
const statuses = ["draft", "published"] as const;

interface ListSearch {
  readonly status?: EntryStatus;
  readonly cursor?: string;
  readonly back?: ReadonlyArray<string>;
}

const cardCells = cn(
  "[&_tbody_td]:border-line [&_tbody_td]:border-t [&_tbody_td]:bg-raised [&_tbody_td]:transition-colors",
  "[&_tbody_tr:last-child_td]:border-b [&_tbody_td:first-child]:border-l [&_tbody_td:last-child]:border-r",
  "[&_tbody_tr:first-child_td:first-child]:rounded-tl-[calc(var(--r-shell)-3px)] [&_tbody_tr:first-child_td:last-child]:rounded-tr-[calc(var(--r-shell)-3px)]",
  "[&_tbody_tr:last-child_td:first-child]:rounded-bl-[calc(var(--r-shell)-3px)] [&_tbody_tr:last-child_td:last-child]:rounded-br-[calc(var(--r-shell)-3px)]",
);
const rowHover = "group-hover:bg-[color-mix(in_oklab,var(--raised),var(--fg)_4%)]";

export const Route = createFileRoute("/_app/collections/$collection/")({
  validateSearch: (search: Record<string, unknown>): ListSearch => ({
    ...(statuses.includes(search.status as EntryStatus) ? { status: search.status as EntryStatus } : {}),
    ...(typeof search.cursor === "string" && search.cursor ? { cursor: search.cursor } : {}),
    ...(Array.isArray(search.back)
      ? { back: search.back.filter((item): item is string => typeof item === "string") }
      : {}),
  }),
  loaderDeps: ({ search }) => ({ status: search.status, cursor: search.cursor }),
  loader: ({ params, deps }) =>
    signedIn(
      api.entries(params.collection, {
        limit: pageSize,
        ...(deps.status ? { status: deps.status } : {}),
        ...(deps.cursor ? { cursor: deps.cursor } : {}),
      }),
    ).catch((error) => {
      if (error?.status === 404) throw notFound();
      throw error;
    }),
  component: CollectionPage,
});

function CollectionPage() {
  const params = Route.useParams();
  const collection = useCollection(params.collection);
  const page = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canEditSchema = useCanEditSchema();
  const { t, locale } = useI18n();
  if (!collection) return <Empty>{t("collection.missing")}</Empty>;

  const back = search.back ?? [];
  const first = back.length * pageSize + 1;
  const last = first + page.data.length - 1;
  const total = page.total ?? collection.entryCount;
  const status = search.status;
  const emptyCollection = !status && back.length === 0 && page.data.length === 0;

  const setStatus = (next: "all" | EntryStatus) => navigate({ search: next === "all" ? {} : { status: next } });
  const next = () =>
    page.nextCursor &&
    navigate({
      search: { ...(status ? { status } : {}), cursor: page.nextCursor, back: [...back, search.cursor ?? ""] },
    });
  const previous = () => {
    const cursor = back.at(-1);
    navigate({
      search: {
        ...(status ? { status } : {}),
        ...(cursor ? { cursor } : {}),
        ...(back.length > 1 ? { back: back.slice(0, -1) } : {}),
      },
    });
  };

  const emptyContent = status ? (
    <Empty>{status === "draft" ? t("list.noDrafts") : t("list.noPublished")}</Empty>
  ) : (
    <EmptyState
      icon={FilePlusIcon}
      title={t("list.emptyTitle")}
      action={
        <Link
          to="/collections/$collection/entries/new"
          params={{ collection: collection.slug }}
          className={buttonClass({ variant: "primary" })}
        >
          <PlusIcon />
          {t("collection.newEntry")}
        </Link>
      }
    >
      {t("list.emptyBody", { collection: collection.name })}
    </EmptyState>
  );

  return (
    <>
      <PageBar
        actions={
          <>
            {canEditSchema ? (
              <Menu
                trigger={
                  <Button icon aria-label={t("collection.actions")}>
                    <MoreHorizontalIcon />
                  </Button>
                }
              >
                <MenuItem
                  onClick={() =>
                    navigate({ to: "/collections/$collection/schema", params: { collection: collection.slug } })
                  }
                >
                  <LayersIcon />
                  {t("collection.editSchema")}
                </MenuItem>
              </Menu>
            ) : null}
            {emptyCollection ? null : (
              <Link
                to="/collections/$collection/entries/new"
                params={{ collection: collection.slug }}
                className={buttonClass({ variant: "primary" })}
              >
                <PlusIcon />
                {t("collection.newEntry")}
              </Link>
            )}
          </>
        }
      >
        <BarTitle>{collection.name}</BarTitle>
        {total === undefined ? null : <span className="shrink-0 text-fg-subtle tabular-nums">{total}</span>}
      </PageBar>
      <div className="flex items-center gap-2 px-4 pt-4 pb-3">
        <Select
          aria-label={t("list.filterByStatus")}
          className="w-40"
          value={status ?? "all"}
          options={[
            { value: "all", label: t("list.statusAll") },
            { value: "draft", label: t("list.statusDraft") },
            { value: "published", label: t("list.statusPublished") },
          ]}
          onChange={setStatus}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 max-md:pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
          <div className={cn("overflow-x-auto", page.data.length > 0 && "max-md:hidden")}>
            <table className={cn("w-full table-fixed border-separate border-spacing-0 tabular-nums", cardCells)}>
              <thead className="max-md:hidden">
                <tr className="text-left text-fg-muted">
                  <th className="h-10 px-4 font-normal">{t("list.title")}</th>
                  <th className="h-10 w-32 px-4 font-normal">{t("list.status")}</th>
                  <th className="h-10 w-[28%] px-4 font-normal">{t("list.slug")}</th>
                  <th className="h-10 w-32 px-4 text-right font-normal">{t("list.updated")}</th>
                </tr>
              </thead>
              <tbody>
                {page.data.length === 0 ? (
                  <tr>
                    <td colSpan={4}>{emptyContent}</td>
                  </tr>
                ) : (
                  page.data.map((entry) => (
                    <tr
                      key={entry.id}
                      onClick={() =>
                        navigate({
                          to: "/collections/$collection/entries/$id",
                          params: { collection: collection.slug, id: entry.id },
                        })
                      }
                      className="group cursor-pointer"
                    >
                      <td className={cn("h-12 truncate px-4", rowHover)}>
                        <Link
                          to="/collections/$collection/entries/$id"
                          params={{ collection: collection.slug, id: entry.id }}
                          className="font-medium text-fg no-underline focus-visible:underline"
                          onClick={(event) => event.stopPropagation()}
                        >
                          {entryTitle(entry, collection)}
                        </Link>
                      </td>
                      <td className={cn("h-12 px-4", rowHover)}>
                        <StatusBadge status={entry.status} />
                      </td>
                      <td className={cn("h-12 truncate px-4 font-mono text-fg-muted text-xs", rowHover)}>
                        {entry.slug}
                      </td>
                      <td className={cn("h-12 truncate px-4 text-right text-fg-muted", rowHover)}>
                        <time dateTime={entry.updatedAt} title={formatDateTime(entry.updatedAt, locale)}>
                          {timeAgo(entry.updatedAt, locale)}
                        </time>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {page.data.length > 0 ? (
            <div className="md:hidden">
              <ul className="m-0 list-none overflow-hidden rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[inset_0_0_0_1px_var(--line)]">
                {page.data.map((entry) => (
                  <li key={entry.id} className="border-line border-t first:border-t-0">
                    <Link
                      to="/collections/$collection/entries/$id"
                      params={{ collection: collection.slug, id: entry.id }}
                      className="flex min-h-15 flex-col justify-center gap-1.5 px-4 py-3 text-fg no-underline active:bg-fill"
                    >
                      <span className="flex min-w-0 items-baseline gap-3">
                        <span className="min-w-0 flex-1 truncate font-medium">{entryTitle(entry, collection)}</span>
                        <time
                          dateTime={entry.updatedAt}
                          className="shrink-0 text-fg-muted text-xs tabular-nums"
                          title={formatDateTime(entry.updatedAt, locale)}
                        >
                          {timeAgo(entry.updatedAt, locale)}
                        </time>
                      </span>
                      <span className="flex min-w-0 items-center gap-2">
                        <StatusBadge status={entry.status} size="sm" />
                        <span className="min-w-0 truncate font-mono text-fg-subtle text-xs">{entry.slug}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {page.data.length > 0 ? (
            <div className="flex min-h-11 items-center justify-between gap-3 py-1.5 pr-2 pl-3.5">
              <span className="text-fg-muted text-xs">
                {total === undefined ? null : t("list.entryCount", { count: total })}
              </span>
              <span className="flex items-center gap-1">
                <span className="mr-1.5 text-fg-muted text-xs tabular-nums">{t("list.range", { first, last })}</span>
                <Button
                  size="sm"
                  icon
                  variant="ghost-muted"
                  aria-label={t("list.previousPage")}
                  disabled={back.length === 0}
                  onClick={previous}
                >
                  <ChevronLeftIcon />
                </Button>
                <Button size="sm" icon aria-label={t("list.nextPage")} disabled={!page.nextCursor} onClick={next}>
                  <ChevronRightIcon />
                </Button>
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}
