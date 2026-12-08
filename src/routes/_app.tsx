import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { CommandPalette } from "../components/command-palette";
import { Sidebar } from "../components/sidebar";
import { api, publicApiBase, signedIn } from "../lib/api";

export const Route = createFileRoute("/_app")({
  loader: () =>
    signedIn(
      Promise.all([api.session(), api.collections()]).then(([session, collections]) => ({ session, collections })),
    ),
  staleTime: 30_000,
  component: AppLayout,
});

function AppLayout() {
  const { session, collections } = Route.useLoaderData();
  const [palette, setPalette] = useState(false);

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
    <div className="flex h-dvh min-h-0 bg-ground">
      <Sidebar session={session} collections={collections} onSearch={() => setPalette(true)} />
      <main className="m-2 ml-0 flex min-w-0 flex-1 flex-col overflow-hidden rounded-shell bg-panel shadow-panel">
        <Outlet />
      </main>
      <CommandPalette open={palette} onOpenChange={setPalette} collections={collections} />
    </div>
  );
}

/** The collection for a route param, from the shell's already-loaded list. */
export const usePublicApiBase = () => publicApiBase(Route.useLoaderData().session);

export const useCollection = (slug: string) => {
  const { collections } = Route.useLoaderData();
  return collections.find((collection) => collection.slug === slug);
};
