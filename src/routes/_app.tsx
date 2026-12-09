import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { Fragment, useEffect, useState } from "react";
import { BranchBanner } from "../components/branches";
import { CommandPalette } from "../components/command-palette";
import { MobileNav } from "../components/mobile-nav";
import { Sidebar } from "../components/sidebar";
import { atLeast } from "../domain/roles";
import { api, type ProjectList, roleIn, signedIn } from "../lib/api";
import { publicApi } from "../lib/public-api";

export const Route = createFileRoute("/_app")({
  loader: () =>
    signedIn(
      Promise.all([
        api.session(),
        api.collections(),
        api.customDomains().catch(() => []),
        api.branches().catch(() => ({ data: [], current: null })),
        api.changeRequests("open").catch(() => []),
        api.projects().catch((): ProjectList => ({ data: [], current: null })),
      ]).then(([session, collections, customDomains, branches, requests, projects]) => ({
        session,
        collections,
        customDomains,
        branches,
        requests,
        projects,
      })),
    ),
  staleTime: 30_000,
  component: AppLayout,
});

function AppLayout() {
  const { session, collections, branches, requests, projects } = Route.useLoaderData();
  const versionControl = useVersionControl();
  const [palette, setPalette] = useState(false);
  const [nav, setNav] = useState(false);
  const location = useRouterState({ select: (state) => state.location.href });

  // biome-ignore lint/correctness/useExhaustiveDependencies: close the phone drawer whenever the page changes
  useEffect(() => setNav(false), [location]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPalette((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <MobileNav
      open={nav}
      onOpenChange={setNav}
      nav={
        <Sidebar
          session={session}
          collections={collections}
          branches={branches}
          projects={projects}
          openRequests={requests.length}
          versionControl={versionControl}
          onSearch={() => {
            setNav(false);
            setPalette(true);
          }}
          className="w-full flex-1"
        />
      }
    >
      <div className="flex h-dvh min-h-0 bg-ground">
        <Sidebar
          session={session}
          collections={collections}
          branches={branches}
          projects={projects}
          openRequests={requests.length}
          versionControl={versionControl}
          onSearch={() => setPalette(true)}
          className="max-md:hidden"
        />
        <main
          data-branch={branches.current ? "" : undefined}
          className="group/main m-2 ml-0 flex min-w-0 flex-1 flex-col overflow-hidden rounded-shell bg-panel shadow-panel max-md:m-0 max-md:rounded-none max-md:shadow-none"
        >
          {branches.current ? (
            <BranchBanner
              branch={branches.current}
              request={requests.find((request) => request.branch === branches.current?.name)?.number}
            />
          ) : null}
          <Fragment key={`${branches.current?.id ?? "main"}:${projects.current?.id ?? ""}`}>
            <Outlet />
          </Fragment>
        </main>
        <CommandPalette
          open={palette}
          onOpenChange={setPalette}
          collections={collections}
          projects={projects}
          canEditSchema={atLeast(roleIn(session), "admin")}
        />
      </div>
    </MobileNav>
  );
}

/** The current project's public content API: its active custom domain, else the app path. */
export const usePublicApi = (origin?: string) => {
  const { session, customDomains, projects } = Route.useLoaderData();
  return publicApi(session, customDomains, origin, projects.current);
};

/** The workspace's projects (default first) and the one the admin works in. */
export const useProjects = () => Route.useLoaderData().projects;

/** The workspace's custom domains, as the shell loaded them. */
export const useCustomDomains = () => Route.useLoaderData().customDomains;

/** Whether the active workspace has version control (history, branches, change requests) turned on. */
export const useVersionControl = () => {
  const { session } = Route.useLoaderData();
  return session.workspaces.find((workspace) => workspace.id === session.activeWorkspaceId)?.versionControl === true;
};

/** The signed-in user's role in the active workspace. */
export const useRole = () => roleIn(Route.useLoaderData().session);

/** Whether the signed-in user may change collections (admins and owners). */
export const useCanEditSchema = () => atLeast(useRole(), "admin");

/** The collection for a route param, from the shell's already-loaded list. */
export const useCollection = (slug: string) => {
  const { collections } = Route.useLoaderData();
  return collections.find((collection) => collection.slug === slug);
};
