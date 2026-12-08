import { Link, useBlocker, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, type Collection, type Entry, type FieldDefinition, issuesByPath } from "../lib/api";
import { cn } from "../lib/cn";
import { entryTitle, type FormValues, titleField, toEntryData, toFormValues } from "../lib/entry";
import { renderMarkdown } from "../lib/markdown";
import { slugify, timeAgo } from "../lib/text";
import { ChevronRightIcon, MoreHorizontalIcon, TrashIcon } from "./icons";
import { BarTitle, PageBar } from "./page-bar";
import { type SaveState, SaveStateLine } from "./save-state";
import { StatusBadge } from "./ui/badge";
import { Button } from "./ui/button";
import { ConfirmDialog, Dialog } from "./ui/dialog";
import { Field, fieldSurface, Input, Textarea } from "./ui/field";
import { Menu, MenuItem } from "./ui/menu";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

export type ReferenceOptions = Record<string, ReadonlyArray<{ value: string; label: string }>>;

interface Snapshot {
  readonly slug: string;
  readonly values: FormValues;
}

const same = (a: Snapshot, b: Snapshot) => JSON.stringify(a) === JSON.stringify(b);

/** Create or edit an entry: a reading column for its fields and an inspector for its properties. */
export function EntryEditor({
  collection,
  entry,
  references,
}: {
  readonly collection: Collection;
  readonly entry?: Entry;
  readonly references: ReferenceOptions;
}) {
  const router = useRouter();
  const navigate = useNavigate();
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
  const [state, setState] = useState<SaveState>("idle");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState<"save" | "publish" | "unpublish" | "delete" | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const leaving = useRef(false);

  const dirty = !same(form, saved);
  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !leaving.current,
    enableBeforeUnload: () => dirty && !leaving.current,
    withResolver: true,
  });

  const setValue = (field: FieldDefinition, value: string | boolean) => {
    setForm((previous) => {
      const values = { ...previous.values, [field.name]: value };
      const slug = !slugEdited && field === title && typeof value === "string" ? slugify(value) : previous.slug;
      return { slug, values };
    });
    setState("dirty");
  };

  const fail = (error: unknown) => {
    const byPath = issuesByPath(error);
    if (error instanceof ApiError && error.code === "conflict") byPath["body.slug"] = error.message;
    setIssues(byPath);
    const fieldIssue = Object.keys(byPath).some((path) => /^(body\.)?data\.|^body\.slug$/.test(path));
    setFormError(
      fieldIssue
        ? "Fix the highlighted fields and save again."
        : error instanceof ApiError
          ? error.message
          : "Couldn't save. Try again.",
    );
    setState("failed");
  };

  const persist = async (): Promise<Entry | null> => {
    const input = { slug: form.slug.trim(), data: toEntryData(fields, form.values) };
    const snapshot = form;
    setIssues({});
    setFormError(null);
    setState("saving");
    try {
      const result = current
        ? !same(snapshot, saved)
          ? await api.updateEntry(current.id, input)
          : current
        : await api.createEntry(collection.slug, input);
      setSaved(snapshot);
      setCurrent(result);
      setState("saved");
      return result;
    } catch (error) {
      fail(error);
      return null;
    }
  };

  const goTo = async (result: Entry) => {
    leaving.current = true;
    await navigate({
      to: "/collections/$collection/entries/$id",
      params: { collection: collection.slug, id: result.id },
      replace: true,
    });
  };

  const save = async () => {
    if (pending) return;
    setPending("save");
    const result = await persist();
    setPending(null);
    if (result && !entry) await goTo(result);
  };

  const publish = async () => {
    if (pending) return;
    setPending("publish");
    const result = await persist();
    if (!result) return setPending(null);
    try {
      setCurrent(await api.publish(result.id));
      setState("saved");
      if (!entry) await goTo(result);
    } catch (error) {
      fail(error);
    }
    setPending(null);
  };

  const unpublish = async () => {
    if (!current || pending) return;
    setPending("unpublish");
    try {
      setCurrent(await api.unpublish(current.id));
    } catch (error) {
      fail(error);
    }
    setPending(null);
  };

  const remove = async () => {
    if (!current) return;
    setPending("delete");
    try {
      await api.deleteEntry(current.id);
      leaving.current = true;
      await router.invalidate();
      await navigate({ to: "/collections/$collection", params: { collection: collection.slug } });
    } catch (error) {
      setConfirmDelete(false);
      setPending(null);
      fail(error);
    }
  };

  const actions = useRef({ save, publish, published: false });
  actions.current = { save, publish, published: current?.status === "published" };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const { save, publish, published } = actions.current;
      if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        void (published ? publish() : save());
      } else if (event.key === "Enter") {
        event.preventDefault();
        void publish();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const published = current?.status === "published";
  const heading = current
    ? entryTitle({ slug: form.slug, data: toEntryData(fields, form.values) }, collection)
    : "New entry";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar
        actions={
          <>
            {published ? (
              <Button
                variant="primary"
                onClick={publish}
                loading={pending === "publish"}
                disabled={!dirty && state !== "failed"}
              >
                Save changes
              </Button>
            ) : (
              <>
                <Button
                  onClick={save}
                  loading={pending === "save"}
                  disabled={Boolean(current) && !dirty && state !== "failed"}
                >
                  Save draft
                </Button>
                <Button variant="primary" onClick={publish} loading={pending === "publish"}>
                  Publish
                </Button>
              </>
            )}
            {published ? (
              <Menu
                trigger={
                  <Button icon aria-label="More actions">
                    <MoreHorizontalIcon />
                  </Button>
                }
              >
                <MenuItem onClick={unpublish}>Unpublish</MenuItem>
              </Menu>
            ) : null}
          </>
        }
      >
        <Link
          to="/collections/$collection"
          params={{ collection: collection.slug }}
          className="min-w-0 max-w-[35%] truncate text-fg-muted no-underline hover:text-fg"
        >
          {collection.name}
        </Link>
        <ChevronRightIcon className="size-3.5 shrink-0 text-fg-icon" />
        <BarTitle>{heading}</BarTitle>
        <SaveStateLine state={state === "dirty" && !current ? "idle" : state} />
      </PageBar>

      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto px-12 py-10">
          <div className="mx-auto flex max-w-content flex-col gap-6">
            {formError ? (
              <p
                role="alert"
                className="m-0 rounded-card bg-danger/12 px-3.5 py-2.5 text-danger [overflow-wrap:anywhere]"
              >
                {formError}
              </p>
            ) : null}
            {fields.length === 0 ? (
              <p className="m-0 text-fg-muted">
                This collection has no fields yet.{" "}
                <Link
                  to="/collections/$collection/schema"
                  params={{ collection: collection.slug }}
                  className="text-link"
                >
                  Add fields to the schema
                </Link>
              </p>
            ) : null}
            {fields.map((field) => (
              <FieldControl
                key={field.name}
                field={field}
                isTitle={field === title}
                value={form.values[field.name] ?? ""}
                error={issues[`data.${field.name}`] ?? issues[`body.data.${field.name}`]}
                options={field.type === "reference" ? (references[field.collection] ?? []) : []}
                onChange={(value) => setValue(field, value)}
              />
            ))}
          </div>
        </div>

        <aside
          className="flex w-inspector shrink-0 flex-col gap-0.5 overflow-y-auto border-line border-l p-4"
          aria-label="Entry properties"
        >
          <h2 className="m-0 mb-2 font-medium text-sm">Entry</h2>
          <Property label="Status">
            {current ? <StatusBadge status={current.status} /> : <span className="text-fg-subtle">Not saved yet</span>}
          </Property>
          <Property label="Slug" htmlFor="entry-slug">
            <input
              id="entry-slug"
              value={form.slug}
              placeholder="my-entry"
              aria-invalid={issues["body.slug"] ? true : undefined}
              onChange={(event) => {
                setForm((previous) => ({ ...previous, slug: event.target.value }));
                setSlugEdited(true);
                setState("dirty");
              }}
              className={cn(
                fieldSurface,
                "-ml-2 h-7 w-[calc(100%+8px)] truncate border-transparent bg-transparent px-2 font-mono text-xs shadow-none hover:border-line-strong",
              )}
            />
          </Property>
          {issues["body.slug"] ? (
            <p role="alert" className="m-0 mb-1 ml-[104px] text-danger text-xs [overflow-wrap:anywhere]">
              {issues["body.slug"]}
            </p>
          ) : null}
          {current ? (
            <>
              <Property label="Updated">
                <time dateTime={current.updatedAt}>{timeAgo(current.updatedAt)}</time>
              </Property>
              <Property label="Published">
                {current.publishedAt ? (
                  <time dateTime={current.publishedAt}>{timeAgo(current.publishedAt)}</time>
                ) : (
                  <span className="text-fg-subtle">Never</span>
                )}
              </Property>
              <Property label="Created">
                <time dateTime={current.createdAt}>{timeAgo(current.createdAt)}</time>
              </Property>
              <Property label="Id">
                <span className="truncate font-mono text-fg-muted text-xs">{current.id}</span>
              </Property>
            </>
          ) : null}
          {current ? (
            <div className="mt-auto -ml-2.5 pt-4">
              <Button variant="danger-ghost" onClick={() => setConfirmDelete(true)}>
                <TrashIcon />
                Delete entry
              </Button>
            </div>
          ) : null}
        </aside>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this entry?"
        description={`"${heading}" is removed for good.${published ? " Its published page stops resolving." : ""}`}
        confirmLabel="Delete entry"
        pending={pending === "delete"}
        onConfirm={remove}
      />
      <Dialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open) blocker.reset?.();
        }}
        title="Discard unsaved changes?"
        description="Your edits to this entry haven't been saved."
        footer={
          <>
            <Button variant="ghost-muted" onClick={() => blocker.reset?.()}>
              Keep editing
            </Button>
            <Button variant="danger" onClick={() => blocker.proceed?.()}>
              Discard changes
            </Button>
          </>
        }
      />
    </div>
  );
}

function Property({
  label,
  htmlFor,
  children,
}: {
  readonly label: string;
  readonly htmlFor?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-8 grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <label htmlFor={htmlFor} className="text-fg-muted">
        {label}
      </label>
      <div className="flex min-w-0 items-center gap-1.5 truncate">{children}</div>
    </div>
  );
}

function FieldControl({
  field,
  isTitle,
  value,
  error,
  options,
  onChange,
}: {
  readonly field: FieldDefinition;
  readonly isTitle: boolean;
  readonly value: string | boolean;
  readonly error: string | undefined;
  readonly options: ReadonlyArray<{ value: string; label: string }>;
  readonly onChange: (value: string | boolean) => void;
}) {
  const id = `field-${field.name}`;
  const label = field.label || field.name;
  const text = typeof value === "string" ? value : "";
  const invalid = error ? true : undefined;
  const optional = field.required ? undefined : "Optional";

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
        <Field label={label} htmlFor={id} error={error} help={optional}>
          <Select
            id={id}
            className="w-full max-w-80"
            value={text || null}
            invalid={Boolean(error)}
            placeholder={options.length ? "Choose an entry…" : "No entries to choose from"}
            options={field.required ? options : [{ value: "", label: "None" }, ...options]}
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
              field.integer ? "Whole number" : undefined,
              field.min !== undefined ? `Min ${field.min}` : undefined,
              field.max !== undefined ? `Max ${field.max}` : undefined,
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
          help={
            field.type === "text" && field.maxLength
              ? `${text.length} / ${field.maxLength}`
              : field.type === "slug"
                ? "Lowercase letters, numbers and dashes"
                : optional
          }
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

function MarkdownField({
  id,
  label,
  value,
  error,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  const [preview, setPreview] = useState(false);
  const html = useMemo(() => (preview ? renderMarkdown(value) : ""), [preview, value]);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <label htmlFor={id} className="font-medium text-sm leading-none">
          {label}
        </label>
        <div className="flex gap-4" role="tablist" aria-label={`${label} view`}>
          {(["Write", "Preview"] as const).map((tab) => {
            const active = (tab === "Preview") === preview;
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setPreview(tab === "Preview")}
                className={cn(
                  "cursor-pointer border-0 border-b border-transparent bg-transparent p-0 pb-0.5 font-medium text-xs",
                  active ? "border-fg text-fg" : "text-fg-muted hover:text-fg",
                )}
              >
                {tab}
              </button>
            );
          })}
        </div>
      </div>
      {preview ? (
        value.trim() ? (
          // biome-ignore lint/security/noDangerouslySetInnerHtml: renderMarkdown escapes all input before adding markup
          <div className="prose min-h-24 py-1" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <p className="m-0 min-h-24 py-1 text-fg-subtle">Nothing to preview yet.</p>
        )
      ) : (
        <Textarea
          id={id}
          value={value}
          placeholder="Write in Markdown"
          aria-invalid={error ? true : undefined}
          onChange={(event) => onChange(event.target.value)}
          className="min-h-48 text-[15px] leading-6"
        />
      )}
      {error ? (
        <p role="alert" className="m-0 text-danger text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
