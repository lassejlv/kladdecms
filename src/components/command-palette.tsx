import { Dialog } from "@base-ui/react/dialog";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/context";
import { api, type Collection, type Entry, type ProjectList } from "../lib/api";
import { cn } from "../lib/cn";
import { entryTitle } from "../lib/entry";
import { CubeIcon, FileTextIcon, LayersIcon, PlusIcon, SearchIcon } from "./icons";
import { useSwitchProject } from "./projects";
import { Kbd } from "./ui/badge";
import { buttonClass } from "./ui/button";
import { backdropClass, dialogMotion } from "./ui/dialog";
import { groupLabelClass, itemClass } from "./ui/overlay";

interface Command {
  readonly id: string;
  readonly group: "Collections" | "Entries" | "Actions";
  readonly label: string;
  readonly context?: string;
  readonly icon: ReactNode;
  readonly run: () => void;
}

const groupLabels = {
  Collections: "nav.collections",
  Entries: "palette.entries",
  Actions: "palette.actions",
} as const;

const highlight = (label: string, query: string) => {
  const at = query ? label.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return label;
  return (
    <>
      {label.slice(0, at)}
      <span className="text-highlight">{label.slice(at, at + query.length)}</span>
      {label.slice(at + query.length)}
    </>
  );
};

/** ⌘K: jump to a collection or one of its recent entries, start something new, or switch project. */
export function CommandPalette({
  open,
  onOpenChange,
  collections,
  projects,
  canEditSchema,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The current project's collections. */
  readonly collections: ReadonlyArray<Collection>;
  readonly projects: ProjectList;
  /** Admins and owners get the New collection action. */
  readonly canEditSchema: boolean;
}) {
  const navigate = useNavigate();
  const switchProject = useSwitchProject();
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [entries, setEntries] = useState<ReadonlyArray<Entry> | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    let cancelled = false;
    Promise.all(collections.map((collection) => api.entries(collection.slug, { limit: 20 }).then((page) => page.data)))
      .then((pages) => {
        if (!cancelled) setEntries(pages.flat());
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, collections]);

  const commands = useMemo<ReadonlyArray<Command>>(() => {
    const go = (run: () => void) => () => {
      onOpenChange(false);
      run();
    };
    const byCollection = new Map(collections.map((collection) => [collection.slug, collection]));
    const all: Array<Command> = [
      ...collections.map((collection) => ({
        id: `c:${collection.slug}`,
        group: "Collections" as const,
        label: collection.name,
        icon: <LayersIcon />,
        run: go(() => navigate({ to: "/collections/$collection", params: { collection: collection.slug } })),
      })),
      ...(entries ?? []).map((entry) => ({
        id: `e:${entry.id}`,
        group: "Entries" as const,
        label: entryTitle(entry, byCollection.get(entry.collection)),
        context: byCollection.get(entry.collection)?.name ?? entry.collection,
        icon: <FileTextIcon />,
        run: go(() =>
          navigate({
            to: "/collections/$collection/entries/$id",
            params: { collection: entry.collection, id: entry.id },
          }),
        ),
      })),
      ...collections.map((collection) => ({
        id: `n:${collection.slug}`,
        group: "Actions" as const,
        label: t("palette.newEntryIn", { collection: collection.name }),
        icon: <PlusIcon />,
        run: go(() =>
          navigate({ to: "/collections/$collection/entries/new", params: { collection: collection.slug } }),
        ),
      })),
      ...(canEditSchema
        ? [
            {
              id: "new-collection",
              group: "Actions" as const,
              label: t("nav.newCollection"),
              icon: <PlusIcon />,
              run: go(() => navigate({ to: "/collections/new" })),
            },
          ]
        : []),
      ...projects.data
        .filter((project) => project.id !== projects.current?.id)
        .map((project) => ({
          id: `p:${project.id}`,
          group: "Actions" as const,
          label: t("palette.switchProject", { project: project.name }),
          icon: <CubeIcon />,
          run: go(() => void switchProject(project.isDefault ? null : project.slug)),
        })),
    ];
    const needle = query.trim().toLowerCase();
    return needle ? all.filter((command) => command.label.toLowerCase().includes(needle)) : all;
  }, [collections, projects, entries, query, navigate, switchProject, onOpenChange, t, canEditSchema]);

  useEffect(() => {
    list.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  });

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((index) => (commands.length ? (index + step + commands.length) % commands.length : 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      commands[active]?.run();
    }
  };

  let lastGroup: string | null = null;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={backdropClass} />
        <Dialog.Popup
          initialFocus={input}
          aria-label={t("palette.label")}
          className={cn(
            "fixed top-[min(15vh,8rem)] left-1/2 z-50 flex max-h-[calc(100dvh-min(15vh,8rem)-1rem)] w-[560px] max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-popover bg-overlay shadow-popover outline-none",
            "max-md:inset-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:rounded-none max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)]",
            dialogMotion,
          )}
        >
          <div className="flex h-12 shrink-0 items-center gap-2 border-line border-b px-3.5 max-md:h-14 max-md:pr-1.5 [&_svg]:size-4 [&_svg]:text-fg-icon">
            <SearchIcon />
            <input
              ref={input}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
              placeholder={t("palette.placeholder")}
              aria-label={t("palette.searchLabel")}
              role="combobox"
              aria-expanded
              aria-controls="command-list"
              aria-activedescendant={commands[active] ? `cmd-${commands[active].id}` : undefined}
              className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-subtle coarse:text-base"
            />
            <Kbd className="max-md:hidden">esc</Kbd>
            <Dialog.Close className={buttonClass({ variant: "ghost-muted" }, "md:hidden")}>
              {t("common.cancel")}
            </Dialog.Close>
          </div>
          <div
            ref={list}
            id="command-list"
            role="listbox"
            className="max-h-80 overflow-y-auto overscroll-contain p-1 max-md:max-h-none max-md:flex-1"
          >
            {commands.length === 0 ? (
              <p className="m-0 px-2.5 py-6 text-center text-fg-muted">
                {entries === null ? t("palette.loading") : t("palette.noMatches")}
              </p>
            ) : (
              commands.map((command, index) => {
                const header = command.group !== lastGroup ? command.group : null;
                lastGroup = command.group;
                return (
                  <div key={command.id}>
                    {header ? <div className={groupLabelClass}>{t(groupLabels[header])}</div> : null}
                    <div
                      id={`cmd-${command.id}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={index === active}
                      data-active={index === active}
                      data-highlighted={index === active ? "" : undefined}
                      onMouseMove={() => setActive(index)}
                      onClick={command.run}
                      onKeyDown={() => undefined}
                      className={itemClass}
                    >
                      {command.icon}
                      <span className="min-w-0 flex-1 truncate">{highlight(command.label, query.trim())}</span>
                      {command.context ? (
                        <span className="max-w-40 shrink-0 truncate text-fg-subtle text-xs">{command.context}</span>
                      ) : null}
                    </div>
                  </div>
                );
              })
            )}
          </div>
          <div className="flex h-9 shrink-0 items-center gap-3.5 border-line border-t px-3.5 text-fg-subtle text-xs max-md:hidden">
            <span className="flex items-center gap-1">
              <Kbd>↵</Kbd> {t("palette.open")}
            </span>
            <span className="flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> {t("palette.move")}
            </span>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
