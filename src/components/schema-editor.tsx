import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { ApiError, api, type Collection, type FieldDefinition, type FieldType, issuesByPath } from "../lib/api";
import { cn } from "../lib/cn";
import { fieldNameOf, slugify } from "../lib/text";
import { useHydrated } from "../lib/use-hydrated";
import { ArrowDownIcon, ArrowUpIcon, ChevronRightIcon, PlusIcon, TrashIcon } from "./icons";
import { BarTitle, PageBar } from "./page-bar";
import { type SaveState, SaveStateLine } from "./save-state";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";
import { Field, Input, InputGroup } from "./ui/field";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

const typeOptions: ReadonlyArray<{ value: FieldType; label: string }> = [
  { value: "text", label: "Text" },
  { value: "markdown", label: "Markdown" },
  { value: "number", label: "Number" },
  { value: "boolean", label: "Yes / no" },
  { value: "date", label: "Date" },
  { value: "reference", label: "Reference" },
  { value: "slug", label: "Slug" },
];

interface Draft {
  readonly key: string;
  readonly label: string;
  readonly name: string;
  readonly nameEdited: boolean;
  readonly type: FieldType;
  readonly required: boolean;
  readonly maxLength: string;
  readonly integer: boolean;
  readonly min: string;
  readonly max: string;
  readonly collection: string;
}

const toDraft = (field: FieldDefinition, index: number): Draft => ({
  key: `f${index}`,
  label: field.label ?? field.name,
  name: field.name,
  nameEdited: true,
  type: field.type,
  required: field.required === true,
  maxLength: field.type === "text" && field.maxLength !== undefined ? String(field.maxLength) : "",
  integer: field.type === "number" && field.integer === true,
  min: field.type === "number" && field.min !== undefined ? String(field.min) : "",
  max: field.type === "number" && field.max !== undefined ? String(field.max) : "",
  collection: field.type === "reference" ? field.collection : "",
});

const blank = (key: string): Draft => ({
  key,
  label: "",
  name: "",
  nameEdited: false,
  type: "text",
  required: false,
  maxLength: "",
  integer: false,
  min: "",
  max: "",
  collection: "",
});

const numberOrText = (value: string) => (value.trim() === "" ? undefined : Number(value));

const toField = (draft: Draft): FieldDefinition => {
  const base = {
    name: draft.name,
    ...(draft.label.trim() ? { label: draft.label.trim() } : {}),
    ...(draft.required ? { required: true } : {}),
  };
  switch (draft.type) {
    case "text": {
      const maxLength = numberOrText(draft.maxLength);
      return { type: "text", ...base, ...(maxLength === undefined ? {} : { maxLength }) };
    }
    case "number": {
      const min = numberOrText(draft.min);
      const max = numberOrText(draft.max);
      return {
        type: "number",
        ...base,
        ...(draft.integer ? { integer: true } : {}),
        ...(min === undefined ? {} : { min }),
        ...(max === undefined ? {} : { max }),
      };
    }
    case "reference":
      return { type: "reference", ...base, collection: draft.collection };
    default:
      return { type: draft.type, ...base };
  }
};

const rowGrid = "grid grid-cols-[minmax(0,1fr)_144px_72px_104px] items-center gap-3";

function Inline({
  label,
  htmlFor,
  width,
  children,
}: {
  readonly label: string;
  readonly htmlFor: string;
  readonly width?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={htmlFor} className="whitespace-nowrap">
        {label}
      </label>
      <div className={width}>{children}</div>
    </div>
  );
}

/** Create or edit a collection: its name, slug and ordered fields. */
export function SchemaEditor({
  collection,
  collections,
}: {
  readonly collection?: Collection;
  readonly collections: ReadonlyArray<Collection>;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const creating = collection === undefined;
  const [name, setName] = useState(collection?.name ?? "");
  const [slug, setSlug] = useState(collection?.slug ?? "");
  const [slugEdited, setSlugEdited] = useState(!creating);
  const [fields, setFields] = useState<ReadonlyArray<Draft>>(() =>
    collection ? collection.fields.map(toDraft) : [{ ...blank("f0"), label: "Title", name: "title", required: true }],
  );
  const added = useRef(0);
  const [state, setState] = useState<SaveState>("idle");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const touch = () => setState((current) => (current === "saving" ? current : "dirty"));
  const update = (key: string, patch: Partial<Draft>) => {
    setFields((current) => current.map((field) => (field.key === key ? { ...field, ...patch } : field)));
    touch();
  };
  const move = (index: number, step: -1 | 1) => {
    setFields((current) => {
      const next = [...current];
      const [field] = next.splice(index, 1);
      if (field) next.splice(index + step, 0, field);
      return next;
    });
    touch();
  };

  const referenceOptions = collections
    .filter((other) => other.slug !== collection?.slug)
    .map((other) => ({ value: other.slug, label: other.name }));

  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    setState("saving");
    setIssues({});
    setFormError(null);
    const definitions = fields.map(toField);
    try {
      if (creating) {
        const created = await api.createCollection({ slug, name: name.trim(), fields: definitions });
        await router.invalidate();
        await navigate({ to: "/collections/$collection", params: { collection: created.slug } });
      } else {
        await api.updateCollection(collection.slug, { name: name.trim(), fields: definitions });
        setState("saved");
        await router.invalidate();
      }
    } catch (error) {
      setState("failed");
      const byPath = issuesByPath(error);
      if (error instanceof ApiError && error.code === "conflict") byPath["body.slug"] = error.message;
      setIssues(byPath);
      if (Object.keys(byPath).length === 0)
        setFormError(error instanceof ApiError ? error.message : "Couldn't save. Try again.");
      else if (byPath["body.fields"]) setFormError(byPath["body.fields"]);
    }
  };

  const remove = async () => {
    if (!collection) return;
    setDeleting(true);
    try {
      await api.deleteCollection(collection.slug);
      await router.invalidate();
      await navigate({ to: "/" });
    } catch (error) {
      setDeleting(false);
      setConfirmDelete(false);
      setFormError(error instanceof ApiError ? error.message : "Couldn't delete the collection.");
    }
  };

  return (
    <form onSubmit={save} className="flex min-h-0 flex-1 flex-col" noValidate>
      <PageBar
        actions={
          <Button
            type="submit"
            variant="primary"
            loading={state === "saving"}
            disabled={!hydrated || (!creating && state !== "dirty" && state !== "failed")}
          >
            {creating ? "Create collection" : "Save schema"}
          </Button>
        }
      >
        {collection ? (
          <>
            <Link
              to="/collections/$collection"
              params={{ collection: collection.slug }}
              className="min-w-0 max-w-[40%] truncate text-fg-muted no-underline hover:text-fg"
            >
              {collection.name}
            </Link>
            <ChevronRightIcon className="size-3.5 shrink-0 text-fg-icon" />
            <BarTitle>Schema</BarTitle>
          </>
        ) : (
          <BarTitle>New collection</BarTitle>
        )}
        <SaveStateLine state={state === "dirty" && creating ? "idle" : state} />
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto px-12 py-10">
        <div className="mx-auto flex max-w-content flex-col gap-6">
          {formError ? (
            <p
              role="alert"
              className="m-0 rounded-card bg-danger/12 px-3.5 py-2.5 text-danger [overflow-wrap:anywhere]"
            >
              {formError}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-4">
            <Field label="Name" htmlFor="collection-name" error={issues["body.name"]}>
              <Input
                id="collection-name"
                value={name}
                placeholder="Blog posts"
                aria-invalid={issues["body.name"] ? true : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  if (!slugEdited) setSlug(slugify(event.target.value));
                  touch();
                }}
              />
            </Field>
            <Field
              label="Slug"
              htmlFor="collection-slug"
              error={issues["body.slug"]}
              help={creating ? "Used in API paths. It can't change later." : "Slugs can't change after creation."}
            >
              <InputGroup
                id="collection-slug"
                prefix="collections/"
                value={slug}
                disabled={!creating}
                invalid={Boolean(issues["body.slug"])}
                onChange={(event) => {
                  setSlug(event.target.value);
                  setSlugEdited(true);
                  touch();
                }}
              />
            </Field>
          </div>

          <section className="flex flex-col gap-3" aria-labelledby="fields-title">
            <div className="flex items-baseline justify-between">
              <h2 id="fields-title" className="m-0 font-medium text-sm">
                Fields
              </h2>
              <span className="text-fg-subtle text-xs">{fields.length} of 100</span>
            </div>
            <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
              <div className={cn(rowGrid, "h-10 px-4 text-fg-muted")} aria-hidden>
                <span>Label</span>
                <span>Type</span>
                <span>Required</span>
              </div>
              <ol className="m-0 list-none overflow-hidden rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
                {fields.length === 0 ? (
                  <li className="px-4 py-8 text-center text-fg-muted">
                    No fields yet. Entries need at least one to hold content.
                  </li>
                ) : null}
                {fields.map((field, index) => {
                  const at = (key: string) => issues[`body.fields.${index}${key ? `.${key}` : ""}`];
                  const rowError = at("") ?? at("type");
                  const id = (part: string) => `${field.key}-${part}`;
                  return (
                    <li
                      key={field.key}
                      className="flex flex-col gap-2.5 border-line border-t px-4 py-3 first:border-t-0"
                      aria-label={`Field ${index + 1}`}
                    >
                      <div className={rowGrid}>
                        <label htmlFor={id("label")} className="sr-only">
                          Label
                        </label>
                        <Input
                          id={id("label")}
                          value={field.label}
                          placeholder="Field label"
                          onChange={(event) =>
                            update(field.key, {
                              label: event.target.value,
                              ...(field.nameEdited ? {} : { name: fieldNameOf(event.target.value) }),
                            })
                          }
                        />
                        <label htmlFor={id("type")} className="sr-only">
                          Type
                        </label>
                        <Select
                          id={id("type")}
                          aria-label="Type"
                          value={field.type}
                          options={typeOptions}
                          onChange={(type) => update(field.key, { type })}
                        />
                        <Switch
                          aria-label="Required"
                          checked={field.required}
                          onChange={(required) => update(field.key, { required })}
                        />
                        <div className="flex items-center justify-end gap-0.5">
                          <Button
                            variant="ghost-muted"
                            icon
                            aria-label="Move up"
                            disabled={index === 0}
                            onClick={() => move(index, -1)}
                          >
                            <ArrowUpIcon />
                          </Button>
                          <Button
                            variant="ghost-muted"
                            icon
                            aria-label="Move down"
                            disabled={index === fields.length - 1}
                            onClick={() => move(index, 1)}
                          >
                            <ArrowDownIcon />
                          </Button>
                          <Button
                            variant="danger-ghost"
                            icon
                            aria-label={`Remove ${field.label || "field"}`}
                            onClick={() => {
                              setFields((current) => current.filter((other) => other.key !== field.key));
                              touch();
                            }}
                          >
                            <TrashIcon />
                          </Button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-fg-muted text-xs">
                        <Inline label="API name" htmlFor={id("name")} width="w-40">
                          <Input
                            id={id("name")}
                            value={field.name}
                            className="h-7 font-mono text-xs"
                            aria-invalid={at("name") ? true : undefined}
                            onChange={(event) => update(field.key, { name: event.target.value, nameEdited: true })}
                          />
                        </Inline>
                        {field.type === "text" ? (
                          <Inline label="Max length" htmlFor={id("max-length")} width="w-20">
                            <Input
                              id={id("max-length")}
                              type="number"
                              inputMode="numeric"
                              min={1}
                              value={field.maxLength}
                              placeholder="None"
                              className="h-7 text-xs"
                              aria-invalid={at("maxLength") ? true : undefined}
                              onChange={(event) => update(field.key, { maxLength: event.target.value })}
                            />
                          </Inline>
                        ) : null}
                        {field.type === "number" ? (
                          <>
                            <Inline label="Min" htmlFor={id("min")} width="w-20">
                              <Input
                                id={id("min")}
                                type="number"
                                value={field.min}
                                placeholder="None"
                                className="h-7 text-xs"
                                onChange={(event) => update(field.key, { min: event.target.value })}
                              />
                            </Inline>
                            <Inline label="Max" htmlFor={id("max")} width="w-20">
                              <Input
                                id={id("max")}
                                type="number"
                                value={field.max}
                                placeholder="None"
                                className="h-7 text-xs"
                                onChange={(event) => update(field.key, { max: event.target.value })}
                              />
                            </Inline>
                            <Inline label="Whole numbers" htmlFor={id("integer")}>
                              <Switch
                                id={id("integer")}
                                checked={field.integer}
                                onChange={(integer) => update(field.key, { integer })}
                              />
                            </Inline>
                          </>
                        ) : null}
                        {field.type === "reference" ? (
                          <Inline label="Collection" htmlFor={id("collection")} width="w-44">
                            <Select
                              id={id("collection")}
                              size="sm"
                              aria-label="Collection"
                              className="w-full"
                              value={field.collection || null}
                              placeholder={referenceOptions.length ? "Choose…" : "No other collections"}
                              options={referenceOptions}
                              invalid={Boolean(at("collection"))}
                              onChange={(target) => update(field.key, { collection: target })}
                            />
                          </Inline>
                        ) : null}
                      </div>
                      {[rowError, at("name"), at("maxLength"), at("min"), at("max"), at("collection")]
                        .filter(Boolean)
                        .map((message) => (
                          <p key={message} role="alert" className="m-0 text-danger text-xs">
                            {message}
                          </p>
                        ))}
                    </li>
                  );
                })}
              </ol>
            </div>
            <div>
              <Button
                variant="ghost"
                className="-ml-2.5"
                disabled={fields.length >= 100}
                onClick={() => {
                  setFields((current) => [...current, blank(`new${added.current++}`)]);
                  touch();
                }}
              >
                <PlusIcon />
                Add field
              </Button>
            </div>
          </section>

          {collection ? (
            <section className="mt-6 flex items-center justify-between gap-4 border-line border-t pt-6">
              <div className="min-w-0">
                <h2 className="m-0 font-medium text-sm">Delete collection</h2>
                <p className="m-0 mt-1 text-fg-muted">Removes the collection and every entry in it.</p>
              </div>
              <Button variant="danger" onClick={() => setConfirmDelete(true)}>
                Delete collection
              </Button>
            </section>
          ) : null}
        </div>
      </div>
      {collection ? (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title="Delete this collection?"
          description={`"${collection.name}" and all of its entries are removed. Published entries stop resolving.`}
          confirmLabel="Delete collection"
          pending={deleting}
          onConfirm={remove}
        />
      ) : null}
    </form>
  );
}
