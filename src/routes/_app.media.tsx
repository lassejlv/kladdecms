import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Empty, EmptyState } from "../components/empty";
import { ImageIcon, TrashIcon, UploadIcon, XIcon } from "../components/icons";
import { formatsHint, MediaThumb, MediaTile, SearchInput, UploadTile, useFilePicker } from "../components/media";
import { BarTitle, PageBar } from "../components/page-bar";
import { StatusBadge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Dialog } from "../components/ui/dialog";
import { Field, Textarea } from "../components/ui/field";
import { Select } from "../components/ui/select";
import { formatBytes, kindLabels, kindOf, typeLabel } from "../domain/media";
import { ApiError, api, type MediaItem, type MediaKind, type MediaUsage, signedIn } from "../lib/api";
import { cn } from "../lib/cn";
import { useFileDrop, useUploads } from "../lib/uploads";

interface MediaSearch {
  readonly q?: string;
  readonly kind?: MediaKind;
}

const kinds = Object.keys(kindLabels) as Array<MediaKind>;
const dateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

export const Route = createFileRoute("/_app/media")({
  head: () => ({ meta: [{ title: "Media · kladdecms" }] }),
  validateSearch: (search: Record<string, unknown>): MediaSearch => ({
    ...(typeof search.q === "string" && search.q ? { q: search.q } : {}),
    ...(kinds.includes(search.kind as MediaKind) ? { kind: search.kind as MediaKind } : {}),
  }),
  loaderDeps: ({ search }) => ({ q: search.q, kind: search.kind }),
  loader: ({ deps }) => signedIn(api.media({ q: deps.q, kind: deps.kind })),
  component: MediaLibrary,
});

function MediaLibrary() {
  const page = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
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
    const next = await api.media({ q: search.q, kind: search.kind, cursor });
    setItems((current) => [...current, ...next.data]);
    setCursor(next.nextCursor);
  };

  const current = items.find((item) => item.id === selected);
  const empty = items.length === 0 && uploads.tasks.length === 0;
  const filtered = Boolean(search.q || search.kind);

  return (
    <>
      <PageBar
        actions={
          <Button variant="primary" onClick={picker.open}>
            <UploadIcon />
            Upload
          </Button>
        }
      >
        <BarTitle>Media</BarTitle>
        <span className="shrink-0 text-fg-subtle tabular-nums">{total}</span>
      </PageBar>
      {picker.element}
      <div className="flex min-h-0 flex-1">
        <div className="relative flex min-w-0 flex-1 flex-col" {...drop.handlers}>
          <div className="flex items-center gap-2 px-4 pt-4 pb-3">
            <SearchInput label="Search by filename" value={query} onChange={setQuery} className="w-[260px]" />
            <Select
              aria-label="Filter by type"
              className="w-40"
              value={search.kind ?? "all"}
              options={[
                { value: "all", label: "Type: All" },
                ...kinds.map((kind) => ({ value: kind, label: `Type: ${kindLabels[kind]}` })),
              ]}
              onChange={(kind) =>
                navigate({ search: (previous) => ({ ...previous, kind: kind === "all" ? undefined : kind }) })
              }
            />
            <span className="ml-auto whitespace-nowrap text-fg-muted text-xs tabular-nums">
              {formatBytes(usedBytes)} of {formatBytes(page.storage.quotaBytes)} used
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
            {empty && filtered ? (
              <Empty>No files match these filters.</Empty>
            ) : empty ? (
              <EmptyState
                page
                icon={ImageIcon}
                title="No files yet"
                action={<Button onClick={picker.open}>Choose files</Button>}
              >
                Drop files anywhere on this page to upload them. {formatsHint(undefined, page.storage.maxFileBytes)}.
              </EmptyState>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(176px,1fr))] gap-x-4 gap-y-5">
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
                  Load more
                </Button>
              </div>
            ) : null}
          </div>
          {drop.over ? (
            <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-card border border-line-focus border-dashed bg-panel/85">
              <span className="flex items-center gap-2 text-fg">
                <UploadIcon className="size-4 text-fg-icon" />
                Drop to upload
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
      {copied ? "Copied" : "Copy URL"}
    </button>
  );
}

function Preview({ item }: { readonly item: MediaItem }) {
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
    <a href={item.url} target="_blank" rel="noreferrer" className="block" aria-label={`Open ${item.filename}`}>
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
      setDeleteError(error instanceof ApiError ? error.message : "Couldn't delete the file.");
    } finally {
      setDeleting(false);
    }
  };

  const used = usage?.length ?? 0;
  const image = kindOf(item.mime) === "image";

  return (
    <aside
      className="flex w-inspector shrink-0 flex-col gap-4 overflow-y-auto border-line border-l p-4"
      aria-label="File details"
    >
      <div className="-mt-1 -mr-1.5 flex items-center justify-between">
        <h2 className="m-0 font-medium text-sm">Details</h2>
        <Button variant="ghost-muted" size="sm" icon aria-label="Close details" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <Preview item={item} />
      <div className="flex flex-col gap-0.5">
        <p className="m-0 mb-1.5 font-medium [overflow-wrap:anywhere]">{item.filename}</p>
        <Property label="Type">
          <span className="truncate">{typeLabel(item.mime)}</span>
        </Property>
        <Property label="Size">
          <span className="tabular-nums">{formatBytes(item.size)}</span>
        </Property>
        {item.width && item.height ? (
          <Property label="Dimensions">
            <span className="tabular-nums">
              {item.width} × {item.height}
            </span>
          </Property>
        ) : null}
        <Property label="Uploaded">
          <time dateTime={item.createdAt}>{dateTime.format(new Date(item.createdAt))}</time>
        </Property>
        <Property label="URL">
          <span className="min-w-0 flex-1 truncate font-mono text-xs" title={item.url}>
            {item.url.replace(/^https?:\/\//, "")}
          </span>
          <CopyUrl value={item.url} />
        </Property>
      </div>
      {image ? (
        <Field
          label="Alt text"
          htmlFor="media-alt"
          help={
            altState === "saving"
              ? "Saving…"
              : altState === "saved"
                ? "Saved"
                : altState === "failed"
                  ? undefined
                  : "Describes the image for screen readers. Sent with it in the API."
          }
          error={altState === "failed" ? "Couldn't save the alt text." : undefined}
        >
          <Textarea
            id="media-alt"
            value={alt}
            maxLength={1000}
            placeholder="A bowl of porridge with blueberries"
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
          Used in {usage === null ? null : <span className="font-normal text-fg-subtle tabular-nums">{used}</span>}
        </h3>
        {usage === null ? (
          <p className="m-0 text-fg-subtle">Checking…</p>
        ) : used === 0 ? (
          <p className="m-0 text-fg-muted">Not used in any entry.</p>
        ) : (
          <UsageList usage={usage} />
        )}
      </section>
      <div className="mt-auto -ml-2.5 pt-2">
        <Button variant="danger-ghost" onClick={() => setConfirm(true)} disabled={usage === null}>
          <TrashIcon />
          Delete file
        </Button>
      </div>
      <Dialog
        open={confirm}
        onOpenChange={(open) => {
          setConfirm(open);
          setDeleteError(null);
        }}
        title="Delete this file?"
        description={
          used === 0
            ? `"${item.filename}" is removed from storage and its URL stops working.`
            : `"${item.filename}" is used in ${used === 1 ? "1 entry" : `${used} entries`}. Deleting it clears it from ${used === 1 ? "that entry" : "them"}, and its URL stops working.`
        }
        footer={
          <>
            <Button variant="ghost-muted" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={remove}>
              {used === 0 ? "Delete file" : "Delete anyway"}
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

function UsageList({ usage }: { readonly usage: ReadonlyArray<MediaUsage> }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
      {usage.map((entry) => (
        <li key={entry.id}>
          <Link
            to="/collections/$collection/entries/$id"
            params={{ collection: entry.collection, id: entry.id }}
            className={cn(
              "-mx-2 flex h-8 min-w-0 items-center gap-2 rounded-item px-2 text-fg no-underline hover:bg-fill",
            )}
          >
            <span className="min-w-0 flex-1 truncate">
              <span className="text-fg-muted">{entry.collectionName} › </span>
              {entry.title}
            </span>
            <StatusBadge status={entry.status} />
          </Link>
        </li>
      ))}
    </ul>
  );
}
