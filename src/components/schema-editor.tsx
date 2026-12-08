import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type ComponentType, type FormEvent, type ReactNode, type SVGProps, useRef, useState } from "react";
import { kindLabels } from "../domain/media";
import {
  ApiError,
  api,
  type Collection,
  type FieldDefinition,
  type FieldType,
  issuesByPath,
  type MediaKind,
} from "../lib/api";
import { cn } from "../lib/cn";
import { fieldNameOf, slugify } from "../lib/text";
import { useHydrated } from "../lib/use-hydrated";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CalendarIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  HashtagIcon,
  ImageIcon,
  LinkIcon,
  PlusIcon,
  ToggleOnIcon,
  TrashIcon,
  TypeIcon,
} from "./icons";
import { BarTitle, PageBar } from "./page-bar";
import { lineFor, type SaveState, SaveStateLine } from "./save-state";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";
import { Field, Input, InputGroup } from "./ui/field";
import { Menu, MenuItem, MenuLabel } from "./ui/menu";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

const types: Record<
  FieldType,
  { readonly label: string; readonly description: string; readonly icon: ComponentType<SVGProps<SVGSVGElement>> }
> = {
  text: { label: "Text", description: "A single line, like a title or a name", icon: TypeIcon },
  markdown: { label: "Markdown", description: "Long-form text with headings, lists and links", icon: FileTextIcon },
  number: { label: "Number", description: "A price, a count or a reading time", icon: HashtagIcon },
  boolean: { label: "Boolean", description: "A yes or no switch", icon: ToggleOnIcon },
  date: { label: "Date", description: "A calendar date", icon: CalendarIcon },
  reference: { label: "Reference", description: "Points to an entry in another collection", icon: LinkIcon },
  slug: { label: "Slug", description: "A URL-safe identifier", icon: TypeIcon },
  media: { label: "Media", description: "An image, video or file from the media library", icon: ImageIcon },
};

const acceptOptions = [
  { value: "any", label: "Any file" },
  ...(Object.keys(kindLabels) as Array<MediaKind>).map((kind) => ({ value: kind, label: kindLabels[kind] })),
] as const;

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
  readonly accept: MediaKind | "any";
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
  accept: field.type === "media" ? (field.accept ?? "any") : "any",
});

const blank = (key: string, type: FieldType): Draft => ({
  key,
  label: "",
  name: "",
  nameEdited: false,
  type,
  required: false,
  maxLength: "",
  integer: false,
  min: "",
  max: "",
  collection: "",
  accept: "any",
});

const numberOrNothing = (value: string) => (value.trim() === "" ? undefined : Number(value));

const toField = (draft: Draft): FieldDefinition => {
  const base = {
    name: draft.name,
    ...(draft.label.trim() ? { label: draft.label.trim() } : {}),
    ...(draft.required ? { required: true } : {}),
  };
  switch (draft.type) {
    case "text": {
      const maxLength = numberOrNothing(draft.maxLength);
      return { type: "text", ...base, ...(maxLength === undefined ? {} : { maxLength }) };
    }
    case "number": {
      const min = numberOrNothing(draft.min);
      const max = numberOrNothing(draft.max);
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
    case "media":
      return { type: "media", ...base, ...(draft.accept === "any" ? {} : { accept: draft.accept }) };
    default:
      return { type: draft.type, ...base };
  }
};

const summary = (draft: Draft, collections: ReadonlyArray<Collection>) => {
  if (draft.type === "text" && draft.maxLength) return `Max ${draft.maxLength}`;
  if (draft.type === "number") {
    return [draft.integer ? "Integer" : undefined, draft.min && `min ${draft.min}`, draft.max && `max ${draft.max}`]
      .filter(Boolean)
      .join(", ")
      .replace(/^./, (first) => first.toUpperCase());
  }
  if (draft.type === "media" && draft.accept !== "any") return `${kindLabels[draft.accept]} only`;
  if (draft.type === "reference" && draft.collection) {
    return `→ ${collections.find((other) => other.slug === draft.collection)?.name ?? draft.collection}`;
  }
  return "";
};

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
  const initialFields = (): ReadonlyArray<Draft> =>
    collection
      ? collection.fields.map(toDraft)
      : [{ ...blank("f0", "text"), label: "Title", name: "title", nameEdited: true, required: true }];
  const [name, setName] = useState(collection?.name ?? "");
  const [slug, setSlug] = useState(collection?.slug ?? "");
  const [slugEdited, setSlugEdited] = useState(!creating);
  const [fields, setFields] = useState(initialFields);
  const [open, setOpen] = useState<string | null>(creating ? "f0" : null);
  const [state, setState] = useState<SaveState>("idle");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const added = useRef(0);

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
  const add = (type: FieldType) => {
    const key = `new${added.current++}`;
    setFields((current) => [...current, blank(key, type)]);
    setOpen(key);
    touch();
  };
  const discard = () => {
    setName(collection?.name ?? "");
    setFields(initialFields());
    setIssues({});
    setFormError(null);
    setOpen(null);
    setState("idle");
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
        await router.invalidate({ sync: true });
        await navigate({ to: "/collections/$collection", params: { collection: created.slug } });
      } else {
        await api.updateCollection(collection.slug, { name: name.trim(), fields: definitions });
        setState("saved");
        await router.invalidate({ sync: true });
      }
    } catch (error) {
      setState("failed");
      const byPath = issuesByPath(error);
      if (error instanceof ApiError && error.code === "conflict") byPath["body.slug"] = error.message;
      setIssues(byPath);
      const firstBadField = fields.find((_, index) =>
        Object.keys(byPath).some((path) => path === `body.fields.${index}` || path.startsWith(`body.fields.${index}.`)),
      );
      if (firstBadField) setOpen(firstBadField.key);
      if (Object.keys(byPath).length === 0) {
        setFormError(error instanceof ApiError ? error.message : "Couldn't save. Try again.");
      } else if (byPath["body.fields"]) {
        setFormError(byPath["body.fields"]);
      }
    }
  };

  const remove = async () => {
    if (!collection) return;
    setDeleting(true);
    try {
      await api.deleteCollection(collection.slug);
      await router.invalidate({ sync: true });
      await navigate({ to: "/" });
    } catch (error) {
      setDeleting(false);
      setConfirmDelete(false);
      setFormError(error instanceof ApiError ? error.message : "Couldn't delete the collection.");
    }
  };

  const dirty = state === "dirty" || state === "failed";
  const entryCount = collection?.entryCount;

  return (
    <form onSubmit={save} className="flex min-h-0 flex-1 flex-col" noValidate>
      <PageBar
        actions={
          <>
            {!creating && dirty ? (
              <Button variant="ghost-muted" onClick={discard}>
                Discard
              </Button>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              loading={state === "saving"}
              disabled={!hydrated || (!creating && !dirty)}
            >
              {creating ? "Create collection" : "Save schema"}
            </Button>
          </>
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
        <SaveStateLine line={lineFor(state === "dirty" && creating ? "idle" : state)} />
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto px-12 py-10">
        <div className="mx-auto flex max-w-content flex-col gap-6">
          <div>
            <h2 className="m-0 font-medium text-lg tracking-tight">{creating ? "New collection" : "Schema"}</h2>
            <p className="m-0 mt-1 text-fg-muted">
              {creating
                ? "A collection is a type of content, like articles or authors. Its fields shape every entry."
                : "Changing fields doesn't touch existing entries. They're checked the next time they're saved."}
            </p>
          </div>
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
                placeholder="Articles"
                aria-invalid={issues["body.name"] ? true : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  if (!slugEdited) setSlug(slugify(event.target.value));
                  touch();
                }}
              />
            </Field>
            <Field
              label="API slug"
              htmlFor="collection-slug"
              error={issues["body.slug"]}
              help={creating ? "Used in API paths. It can't change later." : "Set when the collection was created."}
            >
              <InputGroup
                id="collection-slug"
                prefix="/collections/"
                className="font-mono text-xs"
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

          <section
            className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]"
            aria-labelledby="fields-title"
          >
            <div className="flex h-12 items-center justify-between pr-1.5 pl-3.5">
              <h3 id="fields-title" className="m-0 font-medium text-sm">
                Fields <span className="ml-1 font-normal text-fg-subtle tabular-nums">{fields.length}</span>
              </h3>
              <Menu
                width="w-[300px]"
                trigger={
                  <Button variant="ghost" size="sm" disabled={fields.length >= 100}>
                    <PlusIcon />
                    Add field
                  </Button>
                }
              >
                <MenuLabel>Field type</MenuLabel>
                {(Object.keys(types) as Array<FieldType>).map((type) => {
                  const { label, description, icon: Icon } = types[type];
                  return (
                    <MenuItem key={type} onClick={() => add(type)} className="items-start py-2">
                      <Icon className="mt-0.5" />
                      <span className="flex min-w-0 flex-col">
                        <span>{label}</span>
                        <span className="text-fg-muted text-xs">{description}</span>
                      </span>
                    </MenuItem>
                  );
                })}
              </Menu>
            </div>
            <ol className="m-0 list-none overflow-hidden rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
              {fields.length === 0 ? (
                <li className="px-4 py-8 text-center text-fg-muted">No fields yet. Add one to shape the entries.</li>
              ) : null}
              {fields.map((field, index) => {
                const at = (key: string) => issues[`body.fields.${index}${key ? `.${key}` : ""}`];
                const errors = [
                  at(""),
                  at("name"),
                  at("type"),
                  at("maxLength"),
                  at("min"),
                  at("max"),
                  at("collection"),
                  at("accept"),
                ].filter((message): message is string => Boolean(message));
                const expanded = open === field.key;
                const { label: typeLabel, icon: Icon } = types[field.type];
                const id = (part: string) => `${field.key}-${part}`;
                return (
                  <li
                    key={field.key}
                    className="border-line border-t first:border-t-0"
                    aria-label={`Field ${index + 1}`}
                  >
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : field.key)}
                      className={cn(
                        "flex h-11 w-full cursor-pointer items-center gap-2.5 border-0 bg-transparent px-4 text-left hover:bg-fill [&_svg]:size-4 [&_svg]:shrink-0",
                        expanded && "bg-fill",
                      )}
                    >
                      <Icon className="text-fg-icon" />
                      <span className="min-w-0 truncate font-medium text-fg">{field.label || "Untitled field"}</span>
                      <span className="min-w-0 shrink truncate font-mono text-fg-subtle text-xs">{field.name}</span>
                      <span className="ml-auto shrink-0 text-fg-muted text-xs">{summary(field, collections)}</span>
                      {field.required ? (
                        <Badge tone="faint" className="shrink-0">
                          Required
                        </Badge>
                      ) : null}
                      <span className={cn("w-20 shrink-0", errors.length ? "text-danger" : "text-fg-secondary")}>
                        {errors.length ? "Fix field" : typeLabel}
                      </span>
                      {expanded ? (
                        <ChevronDownIcon className="text-fg-icon" />
                      ) : (
                        <ChevronRightIcon className="text-fg-icon" />
                      )}
                    </button>
                    {expanded ? (
                      <div className="flex flex-col gap-4 bg-fill px-4 pt-2 pb-4 pl-[42px]">
                        <div className="grid grid-cols-2 gap-4">
                          <Field label="Label" htmlFor={id("label")}>
                            <Input
                              id={id("label")}
                              value={field.label}
                              placeholder={typeLabel}
                              onChange={(event) =>
                                update(field.key, {
                                  label: event.target.value,
                                  ...(field.nameEdited ? {} : { name: fieldNameOf(event.target.value) }),
                                })
                              }
                            />
                          </Field>
                          <Field
                            label="API name"
                            htmlFor={id("name")}
                            help="Used as the key in entry data."
                            error={at("name")}
                          >
                            <Input
                              id={id("name")}
                              value={field.name}
                              className="font-mono text-xs"
                              aria-invalid={at("name") ? true : undefined}
                              onChange={(event) => update(field.key, { name: event.target.value, nameEdited: true })}
                            />
                          </Field>
                          {field.type === "text" ? (
                            <Field
                              label="Max length"
                              htmlFor={id("max-length")}
                              error={at("maxLength")}
                              help="Leave empty for no limit."
                            >
                              <Input
                                id={id("max-length")}
                                type="number"
                                inputMode="numeric"
                                min={1}
                                value={field.maxLength}
                                placeholder="No limit"
                                aria-invalid={at("maxLength") ? true : undefined}
                                onChange={(event) => update(field.key, { maxLength: event.target.value })}
                              />
                            </Field>
                          ) : null}
                          {field.type === "number" ? (
                            <>
                              <div className="grid grid-cols-2 gap-3">
                                <Field label="Min" htmlFor={id("min")} error={at("min")}>
                                  <Input
                                    id={id("min")}
                                    type="number"
                                    value={field.min}
                                    placeholder="None"
                                    onChange={(event) => update(field.key, { min: event.target.value })}
                                  />
                                </Field>
                                <Field label="Max" htmlFor={id("max")} error={at("max")}>
                                  <Input
                                    id={id("max")}
                                    type="number"
                                    value={field.max}
                                    placeholder="None"
                                    onChange={(event) => update(field.key, { max: event.target.value })}
                                  />
                                </Field>
                              </div>
                              <Toggle
                                id={id("integer")}
                                label="Whole numbers"
                                hint={field.integer ? "Decimals are rejected" : "Decimals are allowed"}
                                checked={field.integer}
                                onChange={(integer) => update(field.key, { integer })}
                              />
                            </>
                          ) : null}
                          {field.type === "media" ? (
                            <Field label="Accepts" htmlFor={id("accept")} error={at("accept")}>
                              <Select
                                id={id("accept")}
                                aria-label="Accepts"
                                className="w-full"
                                value={field.accept}
                                options={acceptOptions}
                                onChange={(accept) => update(field.key, { accept })}
                              />
                            </Field>
                          ) : null}
                          {field.type === "reference" ? (
                            <Field label="Collection" htmlFor={id("collection")} error={at("collection")}>
                              <Select
                                id={id("collection")}
                                aria-label="Collection"
                                className="w-full"
                                value={field.collection || null}
                                placeholder={referenceOptions.length ? "Choose…" : "No other collections"}
                                options={referenceOptions}
                                invalid={Boolean(at("collection"))}
                                onChange={(target) => update(field.key, { collection: target })}
                              />
                            </Field>
                          ) : null}
                          <Toggle
                            id={id("required")}
                            label="Required"
                            hint={field.required ? "Entries need a value" : "Entries can be saved without it"}
                            checked={field.required}
                            onChange={(required) => update(field.key, { required })}
                          />
                        </div>
                        {[at(""), at("type")].filter(Boolean).map((message) => (
                          <p key={message} role="alert" className="m-0 text-danger text-xs">
                            {message}
                          </p>
                        ))}
                        <div className="-ml-2.5 flex items-center gap-1">
                          <Button
                            variant="danger-ghost"
                            size="sm"
                            onClick={() => {
                              setFields((current) => current.filter((other) => other.key !== field.key));
                              touch();
                            }}
                          >
                            <TrashIcon />
                            Remove field
                          </Button>
                          <span className="flex-1" />
                          <Button
                            variant="ghost-muted"
                            size="sm"
                            icon
                            aria-label="Move up"
                            disabled={index === 0}
                            onClick={() => move(index, -1)}
                          >
                            <ArrowUpIcon />
                          </Button>
                          <Button
                            variant="ghost-muted"
                            size="sm"
                            icon
                            aria-label="Move down"
                            disabled={index === fields.length - 1}
                            onClick={() => move(index, 1)}
                          >
                            <ArrowDownIcon />
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          </section>

          {collection ? (
            <section className="mt-4 flex items-center justify-between gap-4 border-line border-t pt-6">
              <div className="min-w-0">
                <h2 className="m-0 font-medium text-sm">Delete collection</h2>
                <p className="m-0 mt-1 text-fg-muted [overflow-wrap:anywhere]">
                  Deletes {collection.name}
                  {entryCount === undefined
                    ? " and its entries"
                    : ` and its ${entryCount} ${entryCount === 1 ? "entry" : "entries"}`}
                  . They leave the public API right away.
                </p>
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

function Toggle({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly hint: ReactNode;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-medium text-sm leading-[18px]">
        {label}
      </label>
      <div className="flex h-8 items-center gap-2.5">
        <Switch id={id} checked={checked} onChange={onChange} />
        <span className="text-fg-muted">{hint}</span>
      </div>
    </div>
  );
}
