import { Link, useParams, useRouter } from "@tanstack/react-router";
import { atLeast } from "../domain/roles";
import { useI18n } from "../i18n/context";
import {
  api,
  type Branch,
  type BranchSummary,
  type Collection,
  type ProjectList,
  roleIn,
  type Session,
  type Workspace,
} from "../lib/api";
import { cn } from "../lib/cn";
import { firstName } from "../lib/text";
import { BranchSwitcher } from "./branches";
import {
  CheckIcon,
  ChevronUpDownIcon,
  FolderIcon,
  GlobeIcon,
  ImageIcon,
  LogOutIcon,
  PlugIcon,
  PlusIcon,
  PullRequestIcon,
  SearchIcon,
  SettingsIcon,
} from "./icons";
import { KladdeMark } from "./logo";
import { ProjectSwitcher } from "./projects";
import { Kbd } from "./ui/badge";
import { buttonClass } from "./ui/button";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "./ui/menu";

const rowClass =
  "flex h-8 max-md:h-11 min-w-0 items-center gap-2 rounded-item px-2 text-fg-secondary no-underline hover:bg-fill hover:text-fg [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-icon";

const logoClass = "grid size-7 shrink-0 place-items-center rounded-control bg-fg font-medium text-[13px] text-ground";

function WorkspaceSwitcher({ session }: { readonly session: Session }) {
  const router = useRouter();
  const { t } = useI18n();
  const active =
    session.workspaces.find((workspace) => workspace.id === session.activeWorkspaceId) ?? session.workspaces[0];

  if (!active) {
    return (
      <div className="flex h-12 items-center gap-2 px-2">
        <KladdeMark size={24} className="mx-0.5 shrink-0 text-fg" />
        <span className="truncate font-medium">kladdecms</span>
      </div>
    );
  }

  const switchTo = async (workspace: Workspace) => {
    if (workspace.id === active.id) return;
    await api.setActiveWorkspace(workspace.id);
    await router.invalidate({ sync: true });
    await router.navigate({ to: "/" });
  };

  return (
    <Menu
      align="start"
      width="w-60"
      trigger={
        <button
          type="button"
          className="flex h-12 w-full min-w-0 cursor-pointer items-center gap-2 rounded-item bg-transparent px-2 text-left hover:bg-fill focus-visible:ring-3 focus-visible:ring-ring [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-fg-icon"
        >
          <span className={logoClass}>{active.name.slice(0, 1).toUpperCase()}</span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium">{active.name}</span>
            <span className="truncate text-fg-muted text-xs">{active.slug}</span>
          </span>
          <ChevronUpDownIcon />
        </button>
      }
    >
      <MenuLabel>{t("nav.workspaces")}</MenuLabel>
      {session.workspaces.map((workspace) => (
        <MenuItem key={workspace.id} onClick={() => switchTo(workspace)}>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{workspace.name}</span>
            <span className="truncate text-fg-subtle text-xs">{workspace.slug}</span>
          </span>
          {workspace.id === active.id ? <CheckIcon /> : null}
        </MenuItem>
      ))}
    </Menu>
  );
}

export function Sidebar({
  session,
  collections,
  branches,
  projects,
  openRequests,
  versionControl,
  onSearch,
  className,
}: {
  readonly session: Session;
  readonly collections: ReadonlyArray<Collection>;
  readonly branches: { readonly data: ReadonlyArray<BranchSummary>; readonly current: Branch | null };
  /** The workspace's projects; the collections listed are the current one's. */
  readonly projects: ProjectList;
  readonly openRequests: number;
  /** Off hides the branch switcher and change requests. */
  readonly versionControl: boolean;
  readonly onSearch: () => void;
  readonly className?: string;
}) {
  const params = useParams({ strict: false }) as { collection?: string };
  const { user } = session;
  const router = useRouter();
  const { t } = useI18n();

  const signOut = async () => {
    await api.signOut().catch(() => undefined);
    await router.navigate({ to: "/sign-in" });
  };

  return (
    <aside className={cn("flex w-sidebar shrink-0 flex-col gap-1 p-2", className)} aria-label={t("nav.sidebar")}>
      <WorkspaceSwitcher session={session} />
      {versionControl ? <BranchSwitcher branches={branches.data} current={branches.current} /> : null}
      <ProjectSwitcher projects={projects} canManage={atLeast(roleIn(session), "admin")} />
      <button
        type="button"
        onClick={onSearch}
        className="mt-1.5 mb-2 flex h-8 max-md:h-11 cursor-pointer items-center gap-2 rounded-control bg-transparent pr-1.5 pl-2.5 text-fg-subtle shadow-[inset_0_0_0_1px_var(--line)] hover:text-fg-muted hover:shadow-[inset_0_0_0_1px_var(--line-strong)] focus-visible:ring-3 focus-visible:ring-ring [&_svg]:size-4"
      >
        <SearchIcon />
        <span>{t("nav.search")}</span>
        <Kbd className="ml-auto max-md:hidden">⌘K</Kbd>
      </button>
      <Link to="/media" className={rowClass} activeProps={{ className: "bg-fill-selected text-fg [&_svg]:text-fg" }}>
        <ImageIcon />
        {t("nav.media")}
      </Link>
      {versionControl ? (
        <Link
          to="/change-requests"
          search={{ status: "open" }}
          className={rowClass}
          activeProps={{ className: "bg-fill-selected text-fg [&_svg]:text-fg" }}
        >
          <PullRequestIcon />
          <span className="min-w-0 flex-1 truncate">{t("nav.changeRequests")}</span>
          {openRequests > 0 ? (
            <span className="shrink-0 text-fg-subtle text-xs tabular-nums">{openRequests}</span>
          ) : null}
        </Link>
      ) : null}
      <div className="flex items-center justify-between pt-2 pr-1 pb-1 pl-2">
        <span className="font-medium text-fg-subtle text-xs">{t("nav.collections")}</span>
        {atLeast(roleIn(session), "admin") ? (
          <Link
            to="/collections/new"
            aria-label={t("nav.newCollection")}
            title={t("nav.newCollection")}
            className={buttonClass({ variant: "ghost-muted", size: "xs", icon: true }, "max-md:size-9")}
          >
            <PlusIcon />
          </Link>
        ) : (
          <span className="size-6 max-md:size-9" />
        )}
      </div>
      <nav className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto" aria-label={t("nav.collections")}>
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
              <FolderIcon />
              <span className="min-w-0 flex-1 truncate">{collection.name}</span>
              {collection.entryCount === undefined ? null : (
                <span className="shrink-0 text-fg-subtle text-xs tabular-nums">{collection.entryCount}</span>
              )}
            </Link>
          );
        })}
      </nav>
      <Link
        to="/settings"
        search={{ tab: "api" }}
        className={cn(rowClass, "mt-2")}
        activeOptions={{ includeSearch: true }}
        activeProps={{ className: "bg-fill-selected text-fg [&_svg]:text-fg" }}
      >
        <GlobeIcon />
        {t("nav.publicApi")}
      </Link>
      <Link
        to="/settings"
        search={{ tab: "mcp" }}
        className={rowClass}
        activeOptions={{ includeSearch: true }}
        activeProps={{ className: "bg-fill-selected text-fg [&_svg]:text-fg" }}
      >
        <PlugIcon />
        {t("mcp.tab")}
      </Link>
      <Link
        to="/settings"
        search={{ tab: "account" }}
        className={rowClass}
        activeOptions={{ includeSearch: true }}
        activeProps={{ className: "bg-fill-selected text-fg [&_svg]:text-fg" }}
      >
        <SettingsIcon />
        {t("nav.settings")}
      </Link>
      <Menu
        side="top"
        align="start"
        trigger={
          <button
            type="button"
            className={cn(rowClass, "h-10 max-md:h-12 w-full cursor-pointer bg-transparent text-left")}
          >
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
          {t("auth.signOut")}
        </MenuItem>
      </Menu>
    </aside>
  );
}
