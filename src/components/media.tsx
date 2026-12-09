import { type ReactNode, useEffect, useRef, useState } from "react";
import { formatBytes, kindLabels, kindOf, mediaTypes, onlyLabels, typeLabel } from "../domain/media";
import { useI18n } from "../i18n/context";
import type { MessageKey, Translate } from "../i18n/translate";
import { api, type MediaItem, type MediaKind } from "../lib/api";
import { cn } from "../lib/cn";
import { type UploadTask, useFileDrop, useUploads } from "../lib/uploads";
import { FileIcon, FileTextIcon, FilmIcon, MusicIcon, SearchIcon, UploadIcon, XIcon } from "./icons";
import { UpgradeLink } from "./plan";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { Field, fieldSurface } from "./ui/field";

const kindIcons = { video: FilmIcon, audio: MusicIcon, document: FileTextIcon } as const;

/** "PNG · 1.2 MB · 1600×900". */
export const metaLine = (item: Pick<MediaItem, "mime" | "size" | "width" | "height">, locale: string) =>
  [
    typeLabel(item.mime),
    formatBytes(item.size, locale),
    item.width && item.height ? `${item.width}×${item.height}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

/** The value for a file input's accept attribute (extensions too: browsers report .md as blank). */
export const acceptAttribute = (kind?: MediaKind) =>
  [
    ...(kind ? mediaTypes[kind] : Object.values(mediaTypes).flat()),
    ...(!kind || kind === "document" ? [".md"] : []),
  ].join(",");

export const formatsHint = (
  kind: MediaKind | undefined,
  maxFileBytes: number | undefined,
  t: Translate,
  locale: string,
) =>
  [
    kind ? t(kindLabels[kind]) : t("media.allFormats"),
    maxFileBytes ? t("media.upTo", { size: formatBytes(maxFileBytes, locale) }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

/** A file's picture: the image itself, else its kind's icon on the raised surface. */
export function MediaThumb({
  item,
  preview,
  kind,
  className,
}: {
  readonly item?: MediaItem | undefined;
  readonly preview?: string | null;
  readonly kind?: MediaKind | undefined;
  readonly className?: string;
}) {
  const resolved = kind ?? (item ? kindOf(item.mime) : undefined);
  const src = preview ?? (resolved === "image" ? item?.url : undefined);
  const Icon = resolved && resolved !== "image" ? kindIcons[resolved] : FileIcon;
  return (
    <div
      className={cn(
        "relative grid shrink-0 place-items-center overflow-hidden bg-raised shadow-[inset_0_0_0_1px_var(--line)]",
        className,
      )}
    >
      {src ? (
        <img
          src={src}
          alt={item?.alt ?? ""}
          loading="lazy"
          decoding="async"
          draggable={false}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <Icon className="size-5 text-fg-icon" />
      )}
    </div>
  );
}

const tileThumb = "aspect-[4/3] w-full rounded-card";

const pickerTitles = {
  image: "media.chooseImage",
  video: "media.chooseVideo",
  audio: "media.chooseAudio",
  document: "media.chooseDocument",
} as const satisfies Record<MediaKind, MessageKey>;

const useLabels = {
  image: "media.useImage",
  video: "media.useVideo",
  audio: "media.useAudio",
  document: "media.useDocument",
} as const satisfies Record<MediaKind, MessageKey>;

/** A library grid tile: thumbnail, filename and one meta line. */
export function MediaTile({
  item,
  selected,
  onSelect,
  onConfirm,
}: {
  readonly item: MediaItem;
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly onConfirm?: () => void;
}) {
  const { locale } = useI18n();
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      onDoubleClick={onConfirm}
      className="group flex min-w-0 cursor-pointer flex-col gap-2 rounded-card border-0 bg-transparent p-0 text-left outline-none"
    >
      <MediaThumb
        item={item}
        className={cn(
          tileThumb,
          "transition-[outline-color] duration-150 group-focus-visible:ring-3 group-focus-visible:ring-ring",
          "outline-2 outline-offset-2",
          selected ? "outline-fg/70" : "outline-transparent group-hover:outline-line-strong",
        )}
      />
      <span className="flex min-w-0 flex-col px-0.5">
        <span className={cn("truncate", selected ? "text-fg" : "text-fg-secondary group-hover:text-fg")}>
          {item.filename}
        </span>
        <span className="truncate text-fg-muted text-xs tabular-nums">{metaLine(item, locale)}</span>
      </span>
    </button>
  );
}

const percent = (task: UploadTask) => Math.round(task.progress * 100);

/** A thin progress bar: ink filling from the left. */
export function Progress({ value, className }: { readonly value: number; readonly className?: string }) {
  return (
    <span className={cn("block h-0.5 overflow-hidden rounded-full bg-fill-strong", className)}>
      <span
        className="block h-full origin-left rounded-full bg-fg transition-transform duration-150 ease-out"
        style={{ transform: `scaleX(${Math.max(0.02, value)})` }}
      />
    </span>
  );
}

/** A file being uploaded, in the grid where it will land. */
export function UploadTile({ task, onDismiss }: { readonly task: UploadTask; readonly onDismiss: () => void }) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="relative">
        <MediaThumb
          preview={task.preview}
          kind={task.kind}
          className={cn(tileThumb, task.error ? "opacity-40" : "opacity-70")}
        />
        {task.error ? null : <Progress value={task.progress} className="absolute inset-x-3 bottom-3" />}
      </div>
      <span className="flex min-w-0 items-start gap-1 px-0.5">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-fg-secondary">{task.name}</span>
          {task.error ? (
            <>
              <span role="alert" className="text-danger text-xs [overflow-wrap:anywhere]">
                {task.error}
              </span>
              {task.limited ? <UpgradeLink className="text-xs" /> : null}
            </>
          ) : (
            <span className="text-fg-muted text-xs tabular-nums" role="status">
              {t("media.uploading", { percent: percent(task) })}
            </span>
          )}
        </span>
        {task.error ? (
          <Button
            variant="ghost-muted"
            size="xs"
            icon
            aria-label={t("media.dismiss", { name: task.name })}
            onClick={onDismiss}
          >
            <XIcon />
          </Button>
        ) : null}
      </span>
    </div>
  );
}

/** A hidden file input and a function that opens it. */
export function useFilePicker(
  kind: MediaKind | undefined,
  multiple: boolean,
  onFiles: (files: ReadonlyArray<File>) => void,
) {
  const input = useRef<HTMLInputElement>(null);
  const element = (
    <input
      ref={input}
      type="file"
      hidden
      multiple={multiple}
      accept={acceptAttribute(kind)}
      data-testid="media-file-input"
      onChange={(event) => {
        const files = [...(event.target.files ?? [])];
        event.target.value = "";
        if (files.length) onFiles(files);
      }}
    />
  );
  return { element, open: () => input.current?.click() };
}

/** The dashed drop target (DESIGN.md media field): icon, one line with "browse", formats on the right. */
export function Dropzone({
  over,
  hint,
  onBrowse,
  single,
  children,
  className,
}: {
  readonly over: boolean;
  readonly single?: boolean;
  readonly hint: string;
  readonly onBrowse: () => void;
  readonly children?: ReactNode;
  readonly className?: string;
}) {
  const { t, rich } = useI18n();
  return (
    <div
      className={cn(
        "flex min-h-16 items-center gap-3 rounded-card border border-dashed px-4.5 py-3 transition-colors duration-150",
        over ? "border-line-focus bg-fill" : "border-line-hover",
        className,
      )}
    >
      <UploadIcon className="size-4 shrink-0 text-fg-icon" />
      <span className="min-w-0 flex-1 text-fg-muted">
        {over
          ? t("media.dropToUpload")
          : rich(single ? "media.dropOne" : "media.dropMany", {
              browse: (
                <button
                  type="button"
                  onClick={onBrowse}
                  className="cursor-pointer border-0 bg-transparent p-0 font-medium text-link hover:underline focus-visible:underline"
                >
                  {t("media.browse")}
                </button>
              ),
            })}
      </span>
      <span className="shrink-0 text-fg-subtle text-xs">{hint}</span>
      {children}
    </div>
  );
}

function useDebounced<T>(value: T, delay: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export function SearchInput({
  value,
  onChange,
  label,
  className,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly label: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <div
        className={cn(
          fieldSurface,
          "flex h-8 items-center gap-2 pl-2.5 has-[input:focus-visible]:border-line-focus has-[input:focus-visible]:bg-panel has-[input:focus-visible]:ring-3 has-[input:focus-visible]:ring-ring",
        )}
      >
        <SearchIcon className="size-4 shrink-0 text-fg-icon" />
        <input
          type="search"
          aria-label={label}
          placeholder={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent pr-2.5 outline-none placeholder:text-fg-subtle"
        />
      </div>
    </div>
  );
}

/** Choose a file from the library (filtered to the field's kind), or upload one and take it. */
export function MediaPickerDialog({
  open,
  onOpenChange,
  accept,
  onPick,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly accept: MediaKind | undefined;
  readonly onPick: (item: MediaItem) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const q = useDebounced(query, 150);
  const [items, setItems] = useState<ReadonlyArray<MediaItem> | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [maxFileBytes, setMaxFileBytes] = useState<number>();
  const [selected, setSelected] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const uploads = useUploads({
    accept,
    maxFileBytes,
    onUploaded: (item) => {
      setItems((current) => [item, ...(current ?? [])]);
      setSelected(item.id);
    },
  });
  const picker = useFilePicker(accept, false, uploads.start);
  const drop = useFileDrop(uploads.start);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setFailed(false);
    api.media({ q, kind: accept }).then(
      (page) => {
        if (!live) return;
        setItems(page.data);
        setCursor(page.nextCursor);
        setMaxFileBytes(page.storage.maxFileBytes);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [open, q, accept]);

  const more = async () => {
    if (!cursor) return;
    const page = await api.media({ q, kind: accept, cursor });
    setItems((current) => [...(current ?? []), ...page.data]);
    setCursor(page.nextCursor);
  };

  const chosen = items?.find((item) => item.id === selected);
  const pick = (item: MediaItem | undefined) => {
    if (!item) return;
    onPick(item);
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      width="w-[760px]"
      title={t(accept ? pickerTitles[accept] : "media.chooseFile")}
      footer={
        <>
          <Button variant="ghost-muted" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" disabled={!chosen} onClick={() => pick(chosen)}>
            {t(accept ? useLabels[accept] : "media.useFile")}
          </Button>
        </>
      }
    >
      <div className="-mt-1 flex flex-col gap-3" {...drop.handlers}>
        <div className="flex items-center gap-2">
          <SearchInput label={t("media.searchFiles")} value={query} onChange={setQuery} className="flex-1" />
          <Button onClick={picker.open}>
            <UploadIcon />
            {t("media.upload")}
          </Button>
          {picker.element}
        </div>
        <div
          className={cn(
            "-mx-2 h-[400px] overflow-y-auto rounded-card px-2 pt-1 pb-2 outline-offset-[-1px]",
            drop.over && "bg-fill outline outline-line-focus outline-dashed",
          )}
        >
          {items === null ? (
            <p className="m-0 py-16 text-center text-fg-muted">{failed ? t("media.loadFailed") : t("media.loading")}</p>
          ) : items.length === 0 && uploads.tasks.length === 0 ? (
            <p className="m-0 py-16 text-center text-fg-muted">
              {q ? t("media.noMatch", { query: q }) : t("media.pickerEmpty")}
            </p>
          ) : (
            <div className="grid grid-cols-4 gap-x-3 gap-y-4">
              {uploads.tasks.map((task) => (
                <UploadTile key={task.key} task={task} onDismiss={() => uploads.dismiss(task.key)} />
              ))}
              {items.map((item) => (
                <MediaTile
                  key={item.id}
                  item={item}
                  selected={item.id === selected}
                  onSelect={() => setSelected(item.id)}
                  onConfirm={() => pick(item)}
                />
              ))}
            </div>
          )}
          {cursor ? (
            <div className="flex justify-center pt-4">
              <Button variant="ghost-muted" onClick={more}>
                {t("media.loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

/** The entry editor's control for a media field: the chosen file, or a drop target with library and upload. */
export function MediaField({
  label,
  accept,
  required,
  value,
  item,
  error,
  onChange,
}: {
  readonly label: string;
  readonly accept: MediaKind | undefined;
  readonly required: boolean;
  readonly value: string;
  readonly item: MediaItem | undefined;
  readonly error: string | undefined;
  readonly onChange: (id: string, item: MediaItem | undefined) => void;
}) {
  const { t, locale } = useI18n();
  const [picking, setPicking] = useState(false);
  const uploads = useUploads({ accept, onUploaded: (uploaded) => onChange(uploaded.id, uploaded) });
  const picker = useFilePicker(accept, false, (files) => uploads.start(files.slice(0, 1)));
  const drop = useFileDrop((files) => uploads.start(files.slice(0, 1)));
  const task = uploads.tasks.at(-1);
  const help = [required ? undefined : t("field.optional"), accept ? t(onlyLabels[accept]) : undefined]
    .filter(Boolean)
    .join(" · ");

  return (
    <Field label={label} error={error ?? task?.error ?? undefined} help={help || undefined}>
      {value ? (
        <div className="flex min-w-0 items-center gap-3 rounded-card bg-ground p-2 pr-2.5 shadow-[inset_0_0_0_1px_var(--line)]">
          <MediaThumb item={item} className="size-14 rounded-item" />
          <div className="flex min-w-0 flex-1 flex-col">
            {item ? (
              <>
                <span className="truncate text-fg">{item.filename}</span>
                <span className="truncate text-fg-muted text-xs tabular-nums">{metaLine(item, locale)}</span>
              </>
            ) : (
              <span className="text-fg-muted">{t("media.deletedFile")}</span>
            )}
          </div>
          <Button size="sm" onClick={() => setPicking(true)}>
            {t("media.replace")}
          </Button>
          <Button
            size="sm"
            variant="ghost-muted"
            icon
            aria-label={t("media.remove", { field: label })}
            onClick={() => onChange("", undefined)}
          >
            <XIcon />
          </Button>
        </div>
      ) : (
        <div {...drop.handlers}>
          <Dropzone single over={drop.over} hint={formatsHint(accept, undefined, t, locale)} onBrowse={picker.open}>
            {task && !task.error ? (
              <span className="flex w-40 flex-col gap-1.5" role="status">
                <span className="truncate text-fg-muted text-xs tabular-nums">
                  {task.name} · {percent(task)}%
                </span>
                <Progress value={task.progress} />
              </span>
            ) : (
              <Button size="sm" onClick={() => setPicking(true)}>
                {t("media.chooseFromLibrary")}
              </Button>
            )}
          </Dropzone>
        </div>
      )}
      {picker.element}
      <MediaPickerDialog
        open={picking}
        onOpenChange={setPicking}
        accept={accept}
        onPick={(picked) => onChange(picked.id, picked)}
      />
    </Field>
  );
}
