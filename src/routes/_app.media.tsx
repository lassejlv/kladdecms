import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Empty, EmptyState } from "../components/empty";
import { ImageIcon, TrashIcon, UploadIcon, XIcon } from "../components/icons";
import { formatsHint, MediaThumb, MediaTile, SearchInput, UploadTile, useFilePicker } from "../components/media";
import { BarTitle, PageBar } from "../components/page-bar";
import { useSwitchProject } from "../components/projects";
import { StatusBadge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Field, Textarea } from "../components/ui/field";
import { Select } from "../components/ui/select";
import { formatBytes, kindLabels, kindOf, typeLabel } from "../domain/media";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";
import { api, type MediaItem, type MediaKind, type MediaUsage, signedIn } from "../lib/api";
import { cn } from "../lib/cn";
import { errorText } from "../lib/errors";
import { formatDateTime } from "../lib/text";
import { useFileDrop, useUploads } from "../lib/uploads";
import { useProjects } from "./_app";

interface MediaSearch {
  readonly q?: string;
  readonly kind?: MediaKind;
  /** A project's slug: only files uploaded in it. */
  readonly project?: string;
}

const kinds = Object.keys(kindLabels) as Array<MediaKind>;

export const Route = createFileRoute("/_app/media")({
  head: pageTitle("nav.media"),
  validateSearch: (search: Record<string, unknown>): MediaSearch => ({
    ...(typeof search.q === "string" && search.q ? { q: search.q } : {}),
    ...(kinds.includes(search.kind as MediaKind) ? { kind: search.kind as MediaKind } : {}),
    ...(typeof search.project === "string" && search.project ? { project: search.project } : {}),
  }),
  loaderDeps: ({ search }) => ({ q: search.q, kind: search.kind, project: search.project }),
  loader: async ({ deps, parentMatchPromise }) => {
    const projects = (await parentMatchPromise).loaderData?.projects.data ?? [];
    const projectId = deps.project ? projects.find((project) => project.slug === deps.project)?.id : undefined;
    return { projectId, ...(await signedIn(api.media({ q: deps.q, kind: deps.kind, projectId }))) };
  },
  component: MediaLibrary,
});

function MediaLibrary() {
  const page = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { t, locale } = useI18n();
  const projects = useProjects();
  const [query, setQuery] = useState(search.q ?? "");
  const [items, setItems] = useState(page.data);
  const [cursor, setCursor] = useState(page.nextCursor);
  const [total, setTotal] = useState(page.total);
  const [usedBytes, setUsedBytes] = useState(page.storage.usedBytes);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    setItems(page.data);
    setCursor(page.nextCursor);
    setTotal(page.total);
    setUsedBytes(page.storage.usedBytes);
  }, [page]);

  useEffect(() => {
    const next = query.trim();
    if (next === (search.q ?? "")) return;
    const timer = setTimeout(
      () => navigate({ search: (previous) => ({ ...previous, q: next || undefined }), replace: true }),
      200,
    );
    return () => clearTimeout(timer);
  }, [query, search.q, navigate]);

  const uploads = useUploads({
    maxFileBytes: page.storage.maxFileBytes,
    onUploaded: (item) => {
      setItems((current) => [item, ...current]);
      setTotal((count) => count + 1);
      setUsedBytes((used) => used + item.size);
    },
  });
  const picker = useFilePicker(undefined, true, uploads.start);
  const drop = useFileDrop(uploads.start);

  const more = async () => {
    if (!cursor) return;
    const next = await api.media({ q: search.q, kind: search.kind, projectId: page.projectId, cursor });
    setItems((current) => [...current, ...next.data]);
    setCursor(next.nextCursor);
  };

  const current = items.find((item) => item.id === selected);
  const empty = items.length === 0 && uploads.tasks.length === 0;
  const filtered = Boolean(search.q || search.kind || search.project);

  return (
    <>
      <PageBar
        actions={
          <Button variant="primary" onClick={picker.open}>
            <UploadIcon />
            {t("media.upload")}
          </Button>
        }
      >
        <BarTitle>{t("nav.media")}</BarTitle>
        <span className="shrink-0 text-fg-subtle tabular-nums">{total}</span>
      </PageBar>
      {picker.element}
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col" {...drop.handlers}>
          <div className="flex items-center gap-2 px-4 pt-4 pb-3 max-md:flex-wrap">
            <SearchInput
              label={t("media.searchByFilename")}
              value={query}
              onChange={setQuery}
              className={cn(
                "w-[260px] max-md:w-auto max-md:min-w-0 max-md:flex-1",
                projects.data.length > 1 && "max-md:basis-full",
              )}
            />
            <Select
              aria-label={t("media.filterByType")}
              className={cn("w-40", projects.data.length > 1 && "max-md:w-auto max-md:min-w-0 max-md:flex-1")}
              value={search.kind ?? "all"}
              options={[
                { value: "all", label: t("media.typeAll") },
                ...kinds.map((kind) => ({ value: kind, label: t("media.typeIs", { kind: t(kindLabels[kind]) }) })),
              ]}
              onChange={(kind) =>
                navigate({ search: (previous) => ({ ...previous, kind: kind === "all" ? undefined : kind }) })
              }
            />
            {projects.data.length > 1 ? (
              <Select
                aria-label={t("media.filterByProject")}
                className="w-48 max-md:w-auto max-md:min-w-0 max-md:flex-1"
                value={page.projectId ? (search.project ?? "all") : "all"}
                options={[
                  { value: "all", label: t("media.projectAll") },
                  ...projects.data.map((project) => ({ value: project.slug, label: project.name })),
                ]}
                onChange={(project) =>
                  navigate({
                    search: (previous) => ({ ...previous, project: project === "all" ? undefined : project }),
                  })
                }
              />
            ) : null}
            <span className="ml-auto whitespace-nowrap text-fg-muted text-xs tabular-nums max-md:ml-0 max-md:basis-full">
              {t("media.storageUsed", {
                used: formatBytes(usedBytes, locale),
                quota: formatBytes(page.storage.quotaBytes, locale),
              })}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
            {empty && filtered ? (
              <Empty>{t("media.noFilterMatch")}</Empty>
            ) : empty ? (
              <EmptyState
                page
                icon={ImageIcon}
                title={t("media.emptyTitle")}
                action={<Button onClick={picker.open}>{t("media.chooseFiles")}</Button>}
              >
                {t("media.emptyBody", { formats: formatsHint(undefined, page.storage.maxFileBytes, t, locale) })}
              </EmptyState>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-x-4 gap-y-5 max-md:grid-cols-2 max-md:gap-x-3">
                {uploads.tasks.map((task) => (
                  <UploadTile key={task.key} task={task} onDismiss={() => uploads.dismiss(task.key)} />
                ))}
                {items.map((item) => (
                  <MediaTile
                    key={item.id}
                    item={item}
                    selected={item.id === selected}
                    onSelect={() => setSelected(item.id === selected ? null : item.id)}
                  />
                ))}
              </div>
            )}
            {cursor ? (
              <div className="flex justify-center pt-6">
                <Button variant="ghost-muted" onClick={more}>
                  {t("media.loadMore")}
                </Button>
              </div>
            ) : null}
          </div>
          {drop.over ? (
            <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-card border border-line-focus border-dashed bg-panel/85">
              <span className="flex items-center gap-2 text-fg">
                <UploadIcon className="size-4 text-fg-icon" />
                {t("media.dropToUpload")}
              </span>
            </div>
          ) : null}
        </div>
        {current ? (
          <Inspector
            key={current.id}
            item={current}
            onClose={() => setSelected(null)}
            onChange={(next) => setItems((list) => list.map((item) => (item.id === next.id ? next : item)))}
            onDeleted={() => {
              setItems((list) => list.filter((item) => item.id !== current.id));
              setTotal((count) => count - 1);
              setUsedBytes((used) => used - current.size);
              setSelected(null);
            }}
          />
        ) : null}
      </div>
    </>
  );
}

function Property({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="grid min-h-8 grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <span className="text-fg-muted">{label}</span>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}

function CopyUrl({ value }: { readonly value: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true))}
      className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-fg-muted text-xs hover:text-fg focus-visible:underline"
    >
      {copied ? t("editor.copied") : t("media.copyUrl")}
    </button>
  );
}

function Preview({ item }: { readonly item: MediaItem }) {
  const { t } = useI18n();
  const kind = kindOf(item.mime);
  if (kind === "video") {
    return (
      // biome-ignore lint/a11y/useMediaCaption: user uploads have no captions to offer
      <video src={item.url} controls preload="metadata" className="aspect-video w-full rounded-card bg-raised" />
    );
  }
  if (kind === "audio") {
    return (
      // biome-ignore lint/a11y/useMediaCaption: user uploads have no captions to offer
      <audio src={item.url} controls preload="metadata" className="w-full" />
    );
  }
  return (
    <a
      href={item.url}
      target="_blank"
      rel="noreferrer"
      className="block"
      aria-label={t("media.openFile", { name: item.filename })}
    >
      {kind === "image" ? (
        <div className="grid aspect-[4/3] w-full place-items-center overflow-hidden rounded-card bg-raised shadow-[inset_0_0_0_1px_var(--line)]">
          <img src={item.url} alt={item.alt ?? ""} className="max-h-full max-w-full object-contain" />
        </div>
      ) : (
        <MediaThumb item={item} className="aspect-[4/3] w-full rounded-card" />
      )}
    </a>
  );
}

/** The selected file: preview, details, alt text, URL, where it's used, delete. */
function Inspector({
  item,
  onClose,
  onChange,
  onDeleted,
}: {
  readonly item: MediaItem;
  readonly onClose: () => void;
  readonly onChange: (item: MediaItem) => void;
  readonly onDeleted: () => void;
}) {
  const router = useRouter();
  const { t, locale } = useI18n();
  const projects = useProjects();
  const [alt, setAlt] = useState(item.alt ?? "");
  const [altState, setAltState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [usage, setUsage] = useState<ReadonlyArray<MediaUsage> | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.mediaItem(item.id).then(
      (detail) => live && setUsage(detail.usage),
      () => live && setUsage([]),
    );
    return () => {
      live = false;
    };
  }, [item.id]);

  const saveAlt = async () => {
    const next = alt.trim() || null;
    if (next === item.alt) return;
    setAltState("saving");
    try {
      onChange(await api.updateMedia(item.id, { alt: next }));
      setAltState("saved");
    } catch {
      setAltState("failed");
    }
  };

  const remove = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteMedia(item.id, (usage?.length ?? 0) > 0);
      setConfirm(false);
      onDeleted();
      if (usage?.length) await router.invalidate();
    } catch (error) {
      setDeleteError(errorText(error, t));
    } finally {
      setDeleting(false);
    }
  };

  const used = usage?.length ?? 0;
  const image = kindOf(item.mime) === "image";

  return (
    <aside
      className="flex w-inspector shrink-0 flex-col gap-4 overflow-y-auto overscroll-contain border-line border-l p-4 max-md:fixed max-md:inset-0 max-md:z-40 max-md:w-full max-md:border-l-0 max-md:bg-panel max-md:pt-[calc(1rem+env(safe-area-inset-top))] max-md:pb-[calc(1rem+env(safe-area-inset-bottom))]"
      aria-label={t("media.details")}
    >
      <div className="-mt-1 -mr-1.5 flex items-center justify-between">
        <h2 className="m-0 font-medium text-sm">{t("media.detailsTitle")}</h2>
        <Button variant="ghost-muted" size="sm" icon aria-label={t("media.closeDetails")} onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <Preview item={item} />
      <div className="flex flex-col gap-0.5">
        <p className="m-0 mb-1.5 font-medium [overflow-wrap:anywhere]">{item.filename}</p>
        <Property label={t("media.type")}>
          <span className="truncate">{typeLabel(item.mime)}</span>
        </Property>
        <Property label={t("media.size")}>
          <span className="tabular-nums">{formatBytes(item.size, locale)}</span>
        </Property>
        {item.width && item.height ? (
          <Property label={t("media.dimensions")}>
            <span className="tabular-nums">
              {item.width} × {item.height}
            </span>
          </Property>
        ) : null}
        <Property label={t("media.uploaded")}>
          <time dateTime={item.createdAt}>{formatDateTime(item.createdAt, locale)}</time>
        </Property>
        {projects.data.length > 1 ? (
          <Property label={t("media.project")}>
            <span className="truncate">
              {projects.data.find((project) => project.id === item.projectId)?.name ?? t("media.noProject")}
            </span>
          </Property>
        ) : null}
        <Property label={t("media.url")}>
          <span className="min-w-0 flex-1 truncate font-mono text-xs" title={item.url}>
            {item.url.replace(/^https?:\/\//, "")}
          </span>
          <CopyUrl value={item.url} />
        </Property>
      </div>
      {image ? (
        <Field
          label={t("media.altText")}
          htmlFor="media-alt"
          help={
            altState === "saving"
              ? t("save.saving")
              : altState === "saved"
                ? t("save.saved")
                : altState === "failed"
                  ? undefined
                  : t("media.altHelp")
          }
          error={altState === "failed" ? t("media.altFailed") : undefined}
        >
          <Textarea
            id="media-alt"
            value={alt}
            maxLength={1000}
            placeholder={t("media.altPlaceholder")}
            className="min-h-16"
            onChange={(event) => {
              setAlt(event.target.value);
              setAltState("idle");
            }}
            onBlur={saveAlt}
          />
        </Field>
      ) : null}
      <div className="h-px bg-line" />
      <section aria-labelledby="media-usage" className="flex flex-col gap-1">
        <h3 id="media-usage" className="m-0 mb-1 font-medium text-sm">
          {t("media.usedIn")}{" "}
          {usage === null ? null : <span className="font-normal text-fg-subtle tabular-nums">{used}</span>}
        </h3>
        {usage === null ? (
          <p className="m-0 text-fg-subtle">{t("media.checking")}</p>
        ) : used === 0 ? (
          <p className="m-0 text-fg-muted">{t("media.notUsed")}</p>
        ) : (
          <UsageList usage={usage} />
        )}
      </section>
      <div className="mt-auto -ml-2.5 pt-2">
        <Button variant="danger-ghost" onClick={() => setConfirm(true)} disabled={usage === null}>
          <TrashIcon />
          {t("media.delete")}
        </Button>
      </div>
      <Dialog
        open={confirm}
        onOpenChange={(open) => {
          setConfirm(open);
          setDeleteError(null);
        }}
        title={t("media.deleteTitle")}
        description={
          used === 0
            ? t("media.deleteBody", { name: item.filename })
            : t("media.deleteUsedBody", { name: item.filename, count: used })
        }
        footer={
          <>
            <Button variant="ghost-muted" onClick={() => setConfirm(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" loading={deleting} onClick={remove}>
              {used === 0 ? t("media.delete") : t("media.deleteAnyway")}
            </Button>
          </>
        }
      >
        {used > 0 && usage ? <UsageList usage={usage} /> : null}
        {deleteError ? (
          <p role="alert" className="m-0 text-danger">
            {deleteError}
          </p>
        ) : null}
      </Dialog>
    </aside>
  );
}

/** Where a file is used. An entry in another project names it, and opening it switches there first. */
function UsageList({ usage }: { readonly usage: ReadonlyArray<MediaUsage> }) {
  const projects = useProjects();
  const switchProject = useSwitchProject();
  const navigate = useNavigate();
  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
      {usage.map((entry) => {
        const elsewhere =
          projects.current && entry.projectId !== projects.current.id
            ? projects.data.find((project) => project.id === entry.projectId)
            : undefined;
        return (
          <li key={entry.id}>
            <Link
              to="/collections/$collection/entries/$id"
              params={{ collection: entry.collection, id: entry.id }}
              onClick={
                elsewhere
                  ? (event) => {
                      event.preventDefault();
                      void switchProject(elsewhere.isDefault ? null : elsewhere.slug).then(() =>
                        navigate({
                          to: "/collections/$collection/entries/$id",
                          params: { collection: entry.collection, id: entry.id },
                        }),
                      );
                    }
                  : undefined
              }
              className={cn(
                "-mx-2 flex h-8 min-w-0 items-center gap-2 rounded-item px-2 text-fg no-underline hover:bg-fill",
              )}
            >
              <span className="min-w-0 flex-1 truncate">
                <span className="text-fg-muted">
                  {elsewhere ? `${elsewhere.name} › ` : ""}
                  {entry.collectionName} ›{" "}
                </span>
                {entry.title}
              </span>
              <StatusBadge status={entry.status} />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
