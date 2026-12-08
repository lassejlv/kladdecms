import { createFileRoute, Link, notFound, useNavigate, useRouter } from "@tanstack/react-router";
import { HistoryView } from "../components/history";
import { ChevronRightIcon } from "../components/icons";
import { useI18n } from "../i18n/context";
import { api } from "../lib/api";
import { useCollection, useVersionControl } from "./_app";

export const Route = createFileRoute("/_app/collections/$collection/schema_/history")({
  validateSearch: (search: Record<string, unknown>): { commit?: string } =>
    typeof search.commit === "string" ? { commit: search.commit } : {},
  component: SchemaHistory,
});

function SchemaHistory() {
  const { collection: slug } = Route.useParams();
  const { commit } = Route.useSearch();
  const collection = useCollection(slug);
  if (!useVersionControl()) throw notFound();
  const router = useRouter();
  const navigate = useNavigate();
  const { t } = useI18n();
  if (!collection) throw notFound();
  return (
    <HistoryView
      key={collection.id}
      kind="collection"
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
            to="/collections/$collection/schema"
            params={{ collection: slug }}
            className="min-w-0 truncate text-fg-muted no-underline hover:text-fg"
          >
            {t("schema.title")}
          </Link>
        </>
      }
      load={(cursor) => api.collectionCommits(slug, { cursor })}
      restore={async (version) => {
        await api.restoreCollection(slug, version.id);
        await router.invalidate({ sync: true });
        await navigate({ to: "/collections/$collection/schema", params: { collection: slug } });
      }}
      restoreBody={t("history.restoreSchemaBody")}
    />
  );
}
