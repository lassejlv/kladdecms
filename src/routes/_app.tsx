import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CommandPalette } from "../components/command-palette";
import { MobileNav } from "../components/mobile-nav";
import { Sidebar } from "../components/sidebar";
import { api, signedIn } from "../lib/api";
import { publicApi } from "../lib/public-api";

export const Route = createFileRoute("/_app")({
  loader: () =>
    signedIn(
      Promise.all([api.session(), api.collections(), api.customDomains().catch(() => [])]).then(
        ([session, collections, customDomains]) => ({ session, collections, customDomains }),
      ),
    ),
  staleTime: 30_000,
  component: AppLayout,
});

function AppLayout() {
  const { session, collections } = Route.useLoaderData();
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
          onSearch={() => setPalette(true)}
          className="max-md:hidden"
        />
        <main className="m-2 ml-0 flex min-w-0 flex-1 flex-col overflow-hidden rounded-shell bg-panel shadow-panel max-md:m-0 max-md:rounded-none max-md:shadow-none">
          <Outlet />
        </main>
        <CommandPalette open={palette} onOpenChange={setPalette} collections={collections} />
      </div>
    </MobileNav>
  );
}

/** The collection for a route param, from the shell's already-loaded list. */
/** The active workspace's public content API: its active custom domain, else the app path. */
export const usePublicApi = (origin?: string) => {
  const { session, customDomains } = Route.useLoaderData();
  return publicApi(session, customDomains, origin);
};

export const useCollection = (slug: string) => {
  const { collections } = Route.useLoaderData();
  return collections.find((collection) => collection.slug === slug);
};
