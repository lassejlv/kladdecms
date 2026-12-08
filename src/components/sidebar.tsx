import { Link, useParams, useRouter } from "@tanstack/react-router";
import type { AdminUser, Collection } from "../lib/api";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { firstName } from "../lib/text";
import { ChevronUpDownIcon, LayersIcon, LogOutIcon, PlusIcon, SearchIcon } from "./icons";
import { Kbd } from "./ui/badge";
import { buttonClass } from "./ui/button";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "./ui/menu";

const rowClass =
  "flex h-8 min-w-0 items-center gap-2 rounded-item px-2 text-fg-secondary no-underline hover:bg-fill hover:text-fg [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-icon";

export function Sidebar({
  user,
  collections,
  onSearch,
}: {
  readonly user: AdminUser;
  readonly collections: ReadonlyArray<Collection>;
  readonly onSearch: () => void;
}) {
  const params = useParams({ strict: false }) as { collection?: string };
  const router = useRouter();

  const signOut = async () => {
    await api.signOut().catch(() => undefined);
    await router.navigate({ to: "/sign-in" });
  };

  return (
    <aside className="flex w-sidebar shrink-0 flex-col gap-1 p-2" aria-label="Sidebar">
      <div className="flex h-12 items-center gap-2 px-2">
        <span className="grid size-7 place-items-center rounded-control bg-fg font-medium text-[13px] text-ground">
          k
        </span>
        <span className="truncate font-medium">kladdecms</span>
      </div>
      <button
        type="button"
        onClick={onSearch}
        className="mt-1.5 mb-2 flex h-8 cursor-pointer items-center gap-2 rounded-control bg-transparent pr-1.5 pl-2.5 text-fg-subtle shadow-[inset_0_0_0_1px_var(--line)] hover:text-fg-muted hover:shadow-[inset_0_0_0_1px_var(--line-strong)] focus-visible:ring-3 focus-visible:ring-ring [&_svg]:size-4"
      >
        <SearchIcon />
        <span>Search…</span>
        <Kbd className="ml-auto">⌘K</Kbd>
      </button>
      <div className="flex items-center justify-between pt-2 pr-1 pb-1 pl-2">
        <span className="font-medium text-fg-subtle text-xs">Collections</span>
        <Link
          to="/collections/new"
          aria-label="New collection"
          title="New collection"
          className={buttonClass({ variant: "ghost-muted", size: "xs", icon: true })}
        >
          <PlusIcon />
        </Link>
      </div>
      <nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto" aria-label="Collections">
        {collections.map((collection) => {
          const active = params.collection === collection.slug;
          return (
            <Link
              key={collection.id}
              to="/collections/$collection"
              params={{ collection: collection.slug }}
              aria-current={active ? "page" : undefined}
              className={cn(rowClass, active && "bg-fill-selected text-fg [&_svg]:text-fg")}
            >
              <LayersIcon />
              <span className="truncate">{collection.name}</span>
            </Link>
          );
        })}
      </nav>
      <Menu
        side="top"
        align="start"
        trigger={
          <button type="button" className={cn(rowClass, "h-10 w-full cursor-pointer bg-transparent text-left")}>
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-fill-strong font-medium text-fg text-xs">
              {(user.name || user.email).slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1 truncate">{firstName(user.name || user.email)}</span>
            <ChevronUpDownIcon />
          </button>
        }
      >
        <MenuLabel>
          <span className="block truncate">{user.email}</span>
        </MenuLabel>
        <MenuSeparator />
        <MenuItem onClick={signOut}>
          <LogOutIcon />
          Sign out
        </MenuItem>
      </Menu>
    </aside>
  );
}
