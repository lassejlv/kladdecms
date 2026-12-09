import { createFileRoute, Link } from "@tanstack/react-router";
import { EmptyState } from "../components/empty";
import { FolderIcon, FolderPlusIcon, GlobeIcon, PlusIcon } from "../components/icons";
import { BarTitle, PageBar } from "../components/page-bar";
import { buttonClass } from "../components/ui/button";
import { useI18n } from "../i18n/context";
import { api, type ProjectSummary } from "../lib/api";
import { domainFor } from "../lib/domains";
import { Route as AppRoute, useCanEditSchema, useCustomDomains, useProjects } from "./_app";

export const Route = createFileRoute("/_app/")({
  loader: async () => ({ cloud: (await api.instance())?.cloud === true }),
  component: ProjectOverview,
});

/**
 * Where the project is served: its custom domain, or "Not on a custom domain" with a way to the domain
 * settings. Instances without custom domains show nothing.
 */
function ProjectDomain({ project }: { readonly project: ProjectSummary }) {
  const { t, rich } = useI18n();
  const { cloud } = Route.useLoaderData();
  const domains = useCustomDomains();
  const projects = useProjects().data;
  const admin = useCanEditSchema();
  const domain = domainFor(project, domains, projects);
  if (!cloud && !domain) return null;
  return (
    <p className="m-0 flex min-w-0 items-center gap-2 text-fg-muted [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-icon">
      <GlobeIcon />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {domain ? (
          rich("project.servedOn", { hostname: <span className="font-medium text-fg">{domain.hostname}</span> })
        ) : (
          <>
            {t("project.notOnDomain")}
            {admin ? (
              <>
                {" · "}
                <Link to="/settings" search={{ tab: "domain" }} className="text-link no-underline hover:underline">
                  {t("project.domainSettings")}
                </Link>
              </>
            ) : null}
          </>
        )}
      </span>
    </p>
  );
}

/** The current project: its name and description, then its collections with their entry counts. */
function ProjectOverview() {
  const { t } = useI18n();
  const canEditSchema = useCanEditSchema();
  const { collections } = AppRoute.useLoaderData();
  const { current } = useProjects();
  const newCollection = (
    <Link to="/collections/new" className={buttonClass({ variant: "primary" })}>
      <PlusIcon />
      {t("nav.newCollection")}
    </Link>
  );

  if (collections.length === 0) {
    return (
      <>
        <PageBar>
          <BarTitle>{current?.name ?? t("nav.collections")}</BarTitle>
        </PageBar>
        <EmptyState
          page
          icon={FolderPlusIcon}
          title={t("collections.emptyTitle")}
          action={canEditSchema ? newCollection : undefined}
        >
          {canEditSchema ? t("collections.emptyBody") : t("members.emptyCollectionsMember")}
        </EmptyState>
        {current ? (
          <div className="-mt-4 flex justify-center px-4">
            <ProjectDomain project={current} />
          </div>
        ) : null}
      </>
    );
  }

  return (
    <>
      <PageBar actions={canEditSchema ? newCollection : undefined}>
        <BarTitle>{current?.name ?? t("nav.collections")}</BarTitle>
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-12 py-10 max-md:px-4 max-md:pt-5 max-md:pb-[calc(2rem+env(safe-area-inset-bottom))]">
        <div className="mx-auto flex max-w-content flex-col gap-6">
          {current ? (
            <header className="flex flex-col gap-1">
              <h2 className="m-0 font-medium text-xl tracking-tight [overflow-wrap:anywhere]">{current.name}</h2>
              <p className="m-0 whitespace-pre-line text-fg-muted [overflow-wrap:anywhere]">
                {current.description || t("project.overviewLede")}
              </p>
              <div className="mt-2">
                <ProjectDomain project={current} />
              </div>
            </header>
          ) : null}
          <section className="flex flex-col gap-3" aria-labelledby="overview-collections">
            <h3 id="overview-collections" className="m-0 font-medium text-sm">
              {t("nav.collections")}{" "}
              <span className="ml-1 font-normal text-fg-subtle tabular-nums">{collections.length}</span>
            </h3>
            <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
              <ul className="m-0 list-none overflow-hidden rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
                {collections.map((collection) => (
                  <li key={collection.id} className="border-line border-t first:border-t-0">
                    <Link
                      to="/collections/$collection"
                      params={{ collection: collection.slug }}
                      className="flex h-12 min-w-0 items-center gap-3 px-4 text-fg no-underline hover:bg-fill [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-icon"
                    >
                      <FolderIcon />
                      <span className="min-w-0 flex-1 truncate font-medium">{collection.name}</span>
                      <span className="max-w-48 shrink truncate font-mono text-fg-subtle text-xs max-md:hidden">
                        {collection.slug}
                      </span>
                      <span className="shrink-0 text-right text-fg-muted tabular-nums">
                        {t("list.entryCount", { count: collection.entryCount ?? 0 })}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
