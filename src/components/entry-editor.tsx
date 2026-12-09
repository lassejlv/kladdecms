import { Link, useBlocker, useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/context";
import {
  ApiError,
  api,
  type Collection,
  type CommitSummary,
  type Entry,
  type FieldDefinition,
  type MediaItem,
} from "../lib/api";
import { cn } from "../lib/cn";
import { entryTitle, type FormValues, titleField, toEntryData, toFormValues } from "../lib/entry";
import { errorText, isPlanLimit, issueText, translatedIssues } from "../lib/errors";
import { formatDateTime, relativeTime, slugify, timeAgo } from "../lib/text";
import { useCanEditSchema } from "../routes/_app";
import { CommitRowBody, commitRowClass } from "./history";
import { ChevronRightIcon, HistoryIcon, MoreHorizontalIcon, TrashIcon } from "./icons";
import { MarkdownField } from "./markdown-field";
import { MediaField } from "./media";
import { BarTitle, PageBar } from "./page-bar";
import { UpgradePrompt } from "./plan";
import { SaveStateLine, type StatusLine } from "./save-state";
import { StatusBadge } from "./ui/badge";
import { Button } from "./ui/button";
import { ConfirmDialog, Dialog } from "./ui/dialog";
import { Field, fieldSurface, Input } from "./ui/field";
import { Menu, MenuItem } from "./ui/menu";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

export type ReferenceOptions = Record<string, ReadonlyArray<{ value: string; label: string }>>;

interface Snapshot {
  readonly slug: string;
  readonly values: FormValues;
}

const same = (a: Snapshot, b: Snapshot) => JSON.stringify(a) === JSON.stringify(b);
const autosaveDelay = 1200;

/**
 * Create or edit an entry. Drafts autosave and Publish is the primary action. A published entry
 * holds edits as unsaved changes until Update (or Discard), because saving changes the live API.
 */
export function EntryEditor({
  collection,
  entry,
  references,
  media = {},
  apiBase,
  history = false,
}: {
  readonly collection: Collection;
  readonly entry?: Entry;
  readonly references: ReferenceOptions;
  /** The files this entry's media fields point at, by id. */
  readonly media?: Readonly<Record<string, MediaItem>>;
  readonly apiBase: string;
  /** Show the inspector's History section (version control is on). */
  readonly history?: boolean;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const { t, locale } = useI18n();
  const canEditSchema = useCanEditSchema();
  const fields = collection.fields;
  const title = titleField(fields);
  const [current, setCurrent] = useState<Entry | undefined>(entry);
  const initial = useMemo<Snapshot>(
    () => ({ slug: entry?.slug ?? "", values: toFormValues(fields, entry?.data ?? {}) }),
    [entry, fields],
  );
  const [saved, setSaved] = useState(initial);
  const [form, setForm] = useState(initial);
  const [slugEdited, setSlugEdited] = useState(Boolean(entry));
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const [pending, setPending] = useState<"save" | "publish" | "update" | "unpublish" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [files, setFiles] = useState(media);
  const leaving = useRef(false);

  const dirty = !same(form, saved);
  const published = current?.status === "published";
  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !leaving.current,
    enableBeforeUnload: () => dirty && !leaving.current,
    withResolver: true,
  });

  const edit = (next: (previous: Snapshot) => Snapshot) => {
    setForm(next);
    setFailed(false);
  };

  const setValue = (field: FieldDefinition, value: string | boolean) =>
    edit((previous) => ({
      slug: !slugEdited && field === title && typeof value === "string" ? slugify(value) : previous.slug,
      values: { ...previous.values, [field.name]: value },
    }));

  const fail = (error: unknown) => {
    const byPath = translatedIssues(error, t);
    if (error instanceof ApiError && error.code === "conflict") byPath["body.slug"] = issueText(error.message, t);
    setIssues(byPath);
    const fieldIssue = Object.keys(byPath).some((path) => /^(body\.)?data\.|^body\.slug$/.test(path));
    setFormError(
      fieldIssue ? t("editor.fixFields") : error instanceof ApiError ? errorText(error, t) : t("editor.saveOffline"),
    );
    setLimited(isPlanLimit(error));
    setFailed(true);
  };

  const persist = async (): Promise<Entry | null> => {
    const snapshot = form;
    const input = { slug: snapshot.slug.trim(), data: toEntryData(fields, snapshot.values) };
    setSaving(true);
    try {
      const result = current
        ? same(snapshot, saved)
          ? current
          : await api.updateEntry(current.id, input)
        : await api.createEntry(collection.slug, input);
      setSaved(snapshot);
      setCurrent(result);
      setIssues({});
      setFormError(null);
      setFailed(false);
      return result;
    } catch (error) {
      fail(error);
      return null;
    } finally {
      setSaving(false);
    }
  };

  const open = async (result: Entry) => {
    leaving.current = true;
    await router.invalidate({ sync: true });
    await navigate({
      to: "/collections/$collection/entries/$id",
      params: { collection: collection.slug, id: result.id },
      replace: true,
    });
  };

  const run = async (kind: NonNullable<typeof pending>, action: () => Promise<void>) => {
    if (pending) return;
    setPending(kind);
    try {
      await action();
    } finally {
      setPending(null);
    }
  };

  const saveDraft = () =>
    run("save", async () => {
      const result = await persist();
      if (result && !entry) await open(result);
    });

  const publish = () =>
    run("publish", async () => {
      const result = await persist();
      if (!result) return;
      try {
        setCurrent(await api.publish(result.id));
        if (entry) await router.invalidate({ sync: true });
        else await open(result);
      } catch (error) {
        fail(error);
      }
    });

  const update = () =>
    run("update", async () => {
      await persist();
    });

  const discard = () => {
    setForm(saved);
    setIssues({});
    setFormError(null);
    setFailed(false);
  };

  const unpublish = () =>
    run("unpublish", async () => {
      if (!current) return;
      try {
        setCurrent(await api.unpublish(current.id));
        await router.invalidate({ sync: true });
      } catch (error) {
        fail(error);
      }
    });

  const remove = () =>
    run("delete", async () => {
      if (!current) return;
      try {
        await api.deleteEntry(current.id);
        leaving.current = true;
        await router.invalidate({ sync: true });
        await navigate({ to: "/collections/$collection", params: { collection: collection.slug } });
      } catch (error) {
        setConfirmDelete(false);
        fail(error);
      }
    });

  const autosave = current?.status === "draft" && dirty && !failed && !pending && !saving;
  // biome-ignore lint/correctness/useExhaustiveDependencies: restart the timer on every edit; persist reads the latest form
  useEffect(() => {
    if (!autosave) return;
    const timer = setTimeout(() => void persist(), autosaveDelay);
    return () => clearTimeout(timer);
  }, [autosave, form]);

  const actions = useRef({ saveDraft, publish, update, published });
  actions.current = { saveDraft, publish, update, published };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const { saveDraft, publish, update, published } = actions.current;
      if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        void (published ? update() : saveDraft());
      } else if (event.key === "Enter" && !published) {
        event.preventDefault();
        void publish();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const heading = current
    ? entryTitle({ slug: form.slug, data: toEntryData(fields, form.values) }, collection)
    : t("editor.newEntry");

  const line: StatusLine | null = saving
    ? { text: t("save.saving"), shimmer: true }
    : failed
      ? { text: t("save.failed"), tone: "danger" }
      : !current
        ? null
        : published
          ? dirty
            ? { text: t("save.unsaved"), tone: "warning" }
            : {
                text: t("save.publishedAgo", {
                  time: relativeTime(current.publishedAt ?? current.updatedAt, locale),
                }),
              }
          : dirty
            ? { text: t("save.unsaved") }
            : { text: t("save.savedAgo", { time: relativeTime(current.updatedAt, locale) }) };

  const endpoint = `${apiBase}/collections/${collection.slug}/entries/${form.slug || saved.slug}`;

  const buttons = published ? (
    <>
      {dirty ? (
        <Button variant="ghost-muted" onClick={discard} disabled={Boolean(pending)}>
          {t("editor.discard")}
        </Button>
      ) : null}
      <Menu
        trigger={
          <Button icon aria-label={t("editor.moreActions")}>
            <MoreHorizontalIcon />
          </Button>
        }
      >
        <MenuItem onClick={unpublish}>{t("editor.unpublish")}</MenuItem>
      </Menu>
      <Button variant="primary" onClick={update} loading={pending === "update"} disabled={!dirty}>
        {t("editor.update")}
      </Button>
    </>
  ) : (
    <>
      {current ? null : (
        <Button onClick={saveDraft} loading={pending === "save"}>
          {t("editor.saveDraft")}
        </Button>
      )}
      <Button variant="primary" onClick={publish} loading={pending === "publish"}>
        {t("editor.publish")}
      </Button>
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-entry={entry?.id}>
      <PageBar actions={<div className="contents max-md:hidden">{buttons}</div>}>
        <Link
          to="/collections/$collection"
          params={{ collection: collection.slug }}
          className="min-w-0 max-w-[35%] truncate text-fg-muted no-underline hover:text-fg max-md:hidden"
        >
          {collection.name}
        </Link>
        <ChevronRightIcon className="size-3.5 shrink-0 text-fg-icon max-md:hidden" />
        <BarTitle>{heading}</BarTitle>
        <span className="contents max-md:hidden">
          <SaveStateLine line={line} />
        </span>
      </PageBar>

      <div className="flex min-h-0 flex-1 max-lg:flex-col max-lg:overflow-y-auto max-lg:overscroll-contain">
        <div className="min-w-0 flex-1 overflow-y-auto px-12 py-10 max-lg:flex-none max-lg:overflow-visible max-md:px-4 max-md:py-6">
          <div className="mx-auto flex max-w-content flex-col gap-6">
            {formError ? (
              <p
                role="alert"
                className="m-0 rounded-card bg-danger/12 px-3.5 py-2.5 text-danger [overflow-wrap:anywhere]"
              >
                {formError}
              </p>
            ) : null}
            {formError && limited ? <UpgradePrompt /> : null}
            {fields.length === 0 ? (
              <p className="m-0 text-fg-muted">
                {t("editor.noFields")}{" "}
                {canEditSchema ? (
                  <Link
                    to="/collections/$collection/schema"
                    params={{ collection: collection.slug }}
                    className="text-link"
                  >
                    {t("editor.addFields")}
                  </Link>
                ) : null}
              </p>
            ) : null}
            {fields.map((field) =>
              field.type === "media" ? (
                <MediaField
                  key={field.name}
                  label={field.label || field.name}
                  accept={field.accept}
                  required={field.required === true}
                  value={typeof form.values[field.name] === "string" ? (form.values[field.name] as string) : ""}
                  item={files[form.values[field.name] as string]}
                  error={issues[`data.${field.name}`] ?? issues[`body.data.${field.name}`]}
                  onChange={(id, item) => {
                    if (item) setFiles((current) => ({ ...current, [item.id]: item }));
                    setValue(field, id);
                  }}
                />
              ) : (
                <FieldControl
                  key={field.name}
                  field={field}
                  isTitle={field === title}
                  value={form.values[field.name] ?? ""}
                  error={issues[`data.${field.name}`] ?? issues[`body.data.${field.name}`]}
                  options={field.type === "reference" ? (references[field.collection] ?? []) : []}
                  referenceName={field.type === "reference" ? field.collection : undefined}
                  onChange={(value) => setValue(field, value)}
                />
              ),
            )}
          </div>
        </div>

        <aside
          className="flex w-inspector shrink-0 flex-col gap-0.5 overflow-y-auto border-line border-l p-4 max-lg:w-full max-lg:overflow-visible max-lg:border-t max-lg:border-l-0 max-md:pb-8"
          aria-label={t("editor.properties")}
        >
          <h2 className="m-0 mb-2 font-medium text-sm">{t("editor.entry")}</h2>
          <Property label={t("list.status")}>
            {current ? (
              <StatusBadge status={current.status} />
            ) : (
              <span className="text-fg-subtle">{t("editor.notSavedYet")}</span>
            )}
          </Property>
          <Property label={t("list.slug")} htmlFor="entry-slug">
            <input
              id="entry-slug"
              value={form.slug}
              placeholder="my-entry"
              aria-invalid={issues["body.slug"] ? true : undefined}
              onChange={(event) => {
                const slug = event.target.value;
                edit((previous) => ({ ...previous, slug }));
                setSlugEdited(true);
              }}
              className={cn(
                fieldSurface,
                "-ml-2 h-7 w-[calc(100%+8px)] truncate border-transparent bg-transparent px-2 font-mono text-xs shadow-none hover:border-line-strong coarse:text-base max-md:h-10",
              )}
            />
          </Property>
          {issues["body.slug"] ? (
            <p role="alert" className="m-0 mb-1 ml-[104px] text-danger text-xs [overflow-wrap:anywhere]">
              {issues["body.slug"]}
            </p>
          ) : null}
          <Property label={t("editor.collection")}>
            <span className="truncate">{collection.name}</span>
          </Property>
          {current ? (
            <>
              <Property label={t("editor.created")}>
                <time dateTime={current.createdAt}>{formatDateTime(current.createdAt, locale)}</time>
              </Property>
              <Property label={t("list.updated")}>
                <time dateTime={current.updatedAt}>{timeAgo(current.updatedAt, locale)}</time>
              </Property>
              <Property label={t("editor.published")}>
                {current.publishedAt ? (
                  <time dateTime={current.publishedAt}>{formatDateTime(current.publishedAt, locale)}</time>
                ) : (
                  <span className="text-fg-subtle">{t("editor.never")}</span>
                )}
              </Property>
              {history ? <RecentHistory entry={current} collection={collection} /> : null}
              <div className="my-3 h-px bg-line" />
              <h2 className="m-0 mb-2 font-medium text-sm">API</h2>
              <Property label={t("editor.id")}>
                <span className="min-w-0 truncate font-mono text-xs">{current.id}</span>
              </Property>
              <Property label={t("editor.endpoint")}>
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={endpoint}>
                  {endpoint}
                </span>
                <CopyText value={endpoint} />
              </Property>
              <div className="mt-auto -ml-2.5 pt-4">
                <Button variant="danger-ghost" onClick={() => setConfirmDelete(true)}>
                  <TrashIcon />
                  {t("editor.delete")}
                </Button>
              </div>
            </>
          ) : null}
        </aside>
      </div>

      <div className="flex shrink-0 items-center gap-2 border-line border-t bg-panel px-4 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] md:hidden">
        <span className="flex min-w-0 flex-1 items-center">
          <SaveStateLine line={line} className="max-md:ml-0 max-md:min-w-0 max-md:shrink" />
        </span>
        {buttons}
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("editor.deleteTitle")}
        description={t(published ? "editor.deletePublishedBody" : "editor.deleteBody", { title: heading })}
        confirmLabel={t("editor.delete")}
        pending={pending === "delete"}
        onConfirm={remove}
      />
      <Dialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open) blocker.reset?.();
        }}
        title={t("editor.leaveTitle")}
        description={t("editor.leaveBody")}
        footer={
          <>
            <Button variant="ghost-muted" onClick={() => blocker.reset?.()}>
              {t("editor.keepEditing")}
            </Button>
            <Button variant="danger" onClick={() => blocker.proceed?.()}>
              {t("editor.discardChanges")}
            </Button>
          </>
        }
      />
    </div>
  );
}

/** The inspector's last few versions, each opening the history page on it. */
function RecentHistory({ entry, collection }: { readonly entry: Entry; readonly collection: Collection }) {
  const { t } = useI18n();
  const [commits, setCommits] = useState<ReadonlyArray<CommitSummary> | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch after every save, which moves updatedAt.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .entryCommits(entry.id, { limit: 3 })
        .then((page) => {
          if (!cancelled) setCommits(page.data);
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [entry.id, entry.updatedAt]);
  const params = { collection: collection.slug, id: entry.id };
  return (
    <>
      <div className="my-3 h-px bg-line" />
      <h2 className="m-0 mb-1 font-medium text-sm">{t("history.title")}</h2>
      <div className="-mx-2.5 flex flex-col gap-0.5">
        {commits === null
          ? [0, 1, 2].map((row) => <div key={row} className="mx-2.5 h-12 rounded-item bg-fill" />)
          : commits.map((commit, index) => (
              <Link
                key={commit.id}
                to="/collections/$collection/entries/$id/history"
                params={params}
                search={{ commit: commit.id }}
                className={commitRowClass}
              >
                <CommitRowBody commit={commit} fields={collection.fields} current={index === 0} />
              </Link>
            ))}
      </div>
      <Link
        to="/collections/$collection/entries/$id/history"
        params={params}
        className="mt-1 inline-flex items-center gap-1.5 self-start text-link no-underline hover:underline [&_svg]:size-4"
      >
        <HistoryIcon />
        {t("history.viewAll")}
      </Link>
    </>
  );
}

function CopyText({ value }: { readonly value: string }) {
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
      {copied ? t("editor.copied") : t("editor.copy")}
    </button>
  );
}

function Property({
  label,
  htmlFor,
  children,
}: {
  readonly label: string;
  readonly htmlFor?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid min-h-8 grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <label htmlFor={htmlFor} className="text-fg-muted">
        {label}
      </label>
      <div className="flex min-w-0 items-center gap-2">{children}</div>
    </div>
  );
}

function FieldControl({
  field,
  isTitle,
  value,
  error,
  options,
  referenceName,
  onChange,
}: {
  readonly field: FieldDefinition;
  readonly isTitle: boolean;
  readonly value: string | boolean;
  readonly error: string | undefined;
  readonly options: ReadonlyArray<{ value: string; label: string }>;
  readonly referenceName: string | undefined;
  readonly onChange: (value: string | boolean) => void;
}) {
  const { t } = useI18n();
  const id = `field-${field.name}`;
  const label = field.label || field.name;
  const text = typeof value === "string" ? value : "";
  const invalid = error ? true : undefined;
  const optional = field.required ? undefined : t("field.optional");

  if (isTitle) {
    return (
      <div className="flex flex-col gap-2">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        <textarea
          id={id}
          rows={1}
          value={text}
          placeholder={label}
          aria-invalid={invalid}
          onChange={(event) => onChange(event.target.value.replaceAll("\n", " "))}
          className="m-0 block w-full resize-none bg-transparent p-0 font-medium text-2xl text-fg tracking-tight outline-none [field-sizing:content] [overflow-wrap:anywhere] placeholder:text-fg-faint"
        />
        {error ? (
          <p role="alert" className="m-0 text-danger text-xs">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  switch (field.type) {
    case "markdown":
      return <MarkdownField id={id} label={label} value={text} error={error} onChange={onChange} />;
    case "boolean":
      return (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <Switch id={id} checked={value === true} onChange={onChange} />
            <label htmlFor={id} className="font-medium text-sm">
              {label}
            </label>
          </div>
          {error ? (
            <p role="alert" className="m-0 text-danger text-xs">
              {error}
            </p>
          ) : null}
        </div>
      );
    case "reference":
      return (
        <Field
          label={label}
          htmlFor={id}
          error={error}
          help={[optional, referenceName ? t("field.referencesIn", { collection: referenceName }) : undefined]
            .filter(Boolean)
            .join(" · ")}
        >
          <Select
            id={id}
            className="w-full"
            value={text || null}
            invalid={Boolean(error)}
            placeholder={options.length ? t("field.chooseEntry") : t("field.noEntries")}
            options={field.required ? options : [{ value: "", label: t("field.none") }, ...options]}
            onChange={onChange}
          />
        </Field>
      );
    case "number":
      return (
        <Field
          label={label}
          htmlFor={id}
          error={error}
          help={
            [
              optional,
              field.integer ? t("field.wholeNumber") : undefined,
              field.min !== undefined ? t("field.min", { min: field.min }) : undefined,
              field.max !== undefined ? t("field.max", { max: field.max }) : undefined,
            ]
              .filter(Boolean)
              .join(" · ") || undefined
          }
        >
          <Input
            id={id}
            type="number"
            inputMode="decimal"
            value={text}
            aria-invalid={invalid}
            onChange={(event) => onChange(event.target.value)}
            className="max-w-48"
          />
        </Field>
      );
    case "date":
      return (
        <Field label={label} htmlFor={id} error={error} help={optional}>
          <Input
            id={id}
            type="date"
            value={text.slice(0, 10)}
            aria-invalid={invalid}
            onChange={(event) => onChange(event.target.value)}
            className="max-w-48 [color-scheme:dark]"
          />
        </Field>
      );
    default:
      return (
        <Field
          label={label}
          htmlFor={id}
          error={error}
          counter={field.type === "text" && field.maxLength ? `${text.length} / ${field.maxLength}` : undefined}
          help={field.type === "slug" ? t("field.slugHelp") : optional}
        >
          <Input
            id={id}
            value={text}
            aria-invalid={invalid}
            onChange={(event) => onChange(event.target.value)}
            className={field.type === "slug" ? "font-mono text-xs" : undefined}
          />
        </Field>
      );
  }
}
