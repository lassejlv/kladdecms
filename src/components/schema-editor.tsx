import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type ComponentType, type FormEvent, type ReactNode, type SVGProps, useRef, useState } from "react";
import { kindLabels, onlyLabels } from "../domain/media";
import { useI18n } from "../i18n/context";
import type { MessageKey, Translate } from "../i18n/translate";
import { ApiError, api, type Collection, type FieldDefinition, type FieldType, type MediaKind } from "../lib/api";
import { cn } from "../lib/cn";
import { errorText, issueText, translatedIssues } from "../lib/errors";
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
  HistoryIcon,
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
import { Button, buttonClass } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";
import { Field, Input, InputGroup } from "./ui/field";
import { Menu, MenuItem, MenuLabel } from "./ui/menu";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

const types: Record<
  FieldType,
  {
    readonly label: MessageKey;
    readonly description: MessageKey;
    readonly icon: ComponentType<SVGProps<SVGSVGElement>>;
  }
> = {
  text: { label: "types.text", description: "types.textHelp", icon: TypeIcon },
  markdown: { label: "types.markdown", description: "types.markdownHelp", icon: FileTextIcon },
  number: { label: "types.number", description: "types.numberHelp", icon: HashtagIcon },
  boolean: { label: "types.boolean", description: "types.booleanHelp", icon: ToggleOnIcon },
  date: { label: "types.date", description: "types.dateHelp", icon: CalendarIcon },
  reference: { label: "types.reference", description: "types.referenceHelp", icon: LinkIcon },
  slug: { label: "types.slug", description: "types.slugHelp", icon: TypeIcon },
  media: { label: "types.media", description: "types.mediaHelp", icon: ImageIcon },
};

const acceptOptions = (t: Translate) => [
  { value: "any" as const, label: t("media.anyFile") },
  ...(Object.keys(kindLabels) as Array<MediaKind>).map((kind) => ({ value: kind, label: t(kindLabels[kind]) })),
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

const summary = (draft: Draft, collections: ReadonlyArray<Collection>, t: Translate) => {
  if (draft.type === "text" && draft.maxLength) return t("field.max", { max: Number(draft.maxLength) });
  if (draft.type === "number") {
    return [
      draft.integer ? t("field.wholeNumber") : undefined,
      draft.min ? t("field.min", { min: Number(draft.min) }) : undefined,
      draft.max ? t("field.max", { max: Number(draft.max) }) : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (draft.type === "media" && draft.accept !== "any") return t(onlyLabels[draft.accept]);
  if (draft.type === "reference" && draft.collection) {
    return `→ ${collections.find((other) => other.slug === draft.collection)?.name ?? draft.collection}`;
  }
  return "";
};

/** Create or edit a collection: its name, slug and ordered fields. */
export function SchemaEditor({
  collection,
  collections,
  history = false,
}: {
  readonly collection?: Collection;
  readonly collections: ReadonlyArray<Collection>;
  /** Show the History button (version control is on). */
  readonly history?: boolean;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const hydrated = useHydrated();
  const { t } = useI18n();
  const creating = collection === undefined;
  const initialFields = (): ReadonlyArray<Draft> =>
    collection
      ? collection.fields.map(toDraft)
      : [{ ...blank("f0", "text"), label: t("schema.titleField"), name: "title", nameEdited: true, required: true }];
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
      const byPath = translatedIssues(error, t);
      if (error instanceof ApiError && error.code === "conflict") byPath["body.slug"] = issueText(error.message, t);
      setIssues(byPath);
      const firstBadField = fields.find((_, index) =>
        Object.keys(byPath).some((path) => path === `body.fields.${index}` || path.startsWith(`body.fields.${index}.`)),
      );
      if (firstBadField) setOpen(firstBadField.key);
      if (Object.keys(byPath).length === 0) {
        setFormError(error instanceof ApiError ? errorText(error, t) : t("schema.saveOffline"));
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
      setFormError(error instanceof ApiError ? errorText(error, t) : t("schema.deleteFailed"));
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
                {t("editor.discard")}
              </Button>
            ) : null}
            {collection && history ? (
              <Link
                to="/collections/$collection/schema/history"
                params={{ collection: collection.slug }}
                className={buttonClass({ variant: "neutral" }, "no-underline")}
              >
                <HistoryIcon />
                {t("history.title")}
              </Link>
            ) : null}
            <Button
              type="submit"
              variant="primary"
              loading={state === "saving"}
              disabled={!hydrated || (!creating && !dirty)}
            >
              {creating ? t("schema.create") : t("schema.save")}
            </Button>
          </>
        }
      >
        {collection ? (
          <>
            <Link
              to="/collections/$collection"
              params={{ collection: collection.slug }}
              className="min-w-0 max-w-[40%] truncate text-fg-muted no-underline hover:text-fg max-md:hidden"
            >
              {collection.name}
            </Link>
            <ChevronRightIcon className="size-3.5 shrink-0 text-fg-icon max-md:hidden" />
            <BarTitle>{t("schema.title")}</BarTitle>
          </>
        ) : (
          <BarTitle>{t("nav.newCollection")}</BarTitle>
        )}
        <SaveStateLine line={lineFor(state === "dirty" && creating ? "idle" : state, t)} />
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-12 py-10 max-md:px-4 max-md:pt-6 max-md:pb-[calc(2rem+env(safe-area-inset-bottom))]">
        <div className="mx-auto flex max-w-content flex-col gap-6">
          <div>
            <h2 className="m-0 font-medium text-lg tracking-tight">
              {creating ? t("nav.newCollection") : t("schema.title")}
            </h2>
            <p className="m-0 mt-1 text-fg-muted">{creating ? t("schema.createLede") : t("schema.editLede")}</p>
          </div>
          {formError ? (
            <p
              role="alert"
              className="m-0 rounded-card bg-danger/12 px-3.5 py-2.5 text-danger [overflow-wrap:anywhere]"
            >
              {formError}
            </p>
          ) : null}
          <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
            <Field label={t("schema.name")} htmlFor="collection-name" error={issues["body.name"]}>
              <Input
                id="collection-name"
                value={name}
                placeholder={t("schema.namePlaceholder")}
                aria-invalid={issues["body.name"] ? true : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  if (!slugEdited) setSlug(slugify(event.target.value));
                  touch();
                }}
              />
            </Field>
            <Field
              label={t("schema.apiSlug")}
              htmlFor="collection-slug"
              error={issues["body.slug"]}
              help={creating ? t("schema.apiSlugHelp") : t("schema.apiSlugFixed")}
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
                {t("schema.fields")}{" "}
                <span className="ml-1 font-normal text-fg-subtle tabular-nums">{fields.length}</span>
              </h3>
              <Menu
                width="w-[300px]"
                trigger={
                  <Button variant="ghost" size="sm" disabled={fields.length >= 100}>
                    <PlusIcon />
                    {t("schema.addField")}
                  </Button>
                }
              >
                <MenuLabel>{t("schema.fieldType")}</MenuLabel>
                {(Object.keys(types) as Array<FieldType>).map((type) => {
                  const { label, description, icon: Icon } = types[type];
                  return (
                    <MenuItem key={type} onClick={() => add(type)} className="items-start py-2">
                      <Icon className="mt-0.5" />
                      <span className="flex min-w-0 flex-col">
                        <span>{t(label)}</span>
                        <span className="text-fg-muted text-xs">{t(description)}</span>
                      </span>
                    </MenuItem>
                  );
                })}
              </Menu>
            </div>
            <ol className="m-0 list-none overflow-hidden rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
              {fields.length === 0 ? (
                <li className="px-4 py-8 text-center text-fg-muted">{t("schema.noFields")}</li>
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
                const { label: typeKey, icon: Icon } = types[field.type];
                const typeLabel = t(typeKey);
                const id = (part: string) => `${field.key}-${part}`;
                return (
                  <li
                    key={field.key}
                    className="border-line border-t first:border-t-0"
                    aria-label={t("schema.fieldNumber", { number: index + 1 })}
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
                      <span className="min-w-0 truncate font-medium text-fg">
                        {field.label || t("schema.untitledField")}
                      </span>
                      <span className="min-w-0 shrink truncate font-mono text-fg-subtle text-xs">{field.name}</span>
                      <span className="ml-auto shrink-0 text-fg-muted text-xs max-md:hidden">
                        {summary(field, collections, t)}
                      </span>
                      {field.required ? (
                        <Badge tone="faint" className="shrink-0 max-md:hidden">
                          {t("schema.required")}
                        </Badge>
                      ) : null}
                      <span
                        className={cn(
                          "w-20 shrink-0 max-md:ml-auto max-md:w-auto",
                          errors.length ? "text-danger" : "text-fg-secondary",
                        )}
                      >
                        {errors.length ? t("schema.fixField") : typeLabel}
                      </span>
                      {expanded ? (
                        <ChevronDownIcon className="text-fg-icon" />
                      ) : (
                        <ChevronRightIcon className="text-fg-icon" />
                      )}
                    </button>
                    {expanded ? (
                      <div className="flex flex-col gap-4 bg-fill px-4 pt-2 pb-4 pl-[42px] max-md:pl-4">
                        <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
                          <Field label={t("schema.label")} htmlFor={id("label")}>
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
                            label={t("schema.apiName")}
                            htmlFor={id("name")}
                            help={t("schema.apiNameHelp")}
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
                              label={t("schema.maxLength")}
                              htmlFor={id("max-length")}
                              error={at("maxLength")}
                              help={t("schema.maxLengthHelp")}
                            >
                              <Input
                                id={id("max-length")}
                                type="number"
                                inputMode="numeric"
                                min={1}
                                value={field.maxLength}
                                placeholder={t("schema.noLimit")}
                                aria-invalid={at("maxLength") ? true : undefined}
                                onChange={(event) => update(field.key, { maxLength: event.target.value })}
                              />
                            </Field>
                          ) : null}
                          {field.type === "number" ? (
                            <>
                              <div className="grid grid-cols-2 gap-3">
                                <Field label={t("schema.min")} htmlFor={id("min")} error={at("min")}>
                                  <Input
                                    id={id("min")}
                                    type="number"
                                    value={field.min}
                                    placeholder={t("field.none")}
                                    onChange={(event) => update(field.key, { min: event.target.value })}
                                  />
                                </Field>
                                <Field label={t("schema.max")} htmlFor={id("max")} error={at("max")}>
                                  <Input
                                    id={id("max")}
                                    type="number"
                                    value={field.max}
                                    placeholder={t("field.none")}
                                    onChange={(event) => update(field.key, { max: event.target.value })}
                                  />
                                </Field>
                              </div>
                              <Toggle
                                id={id("integer")}
                                label={t("schema.wholeNumbers")}
                                hint={field.integer ? t("schema.decimalsRejected") : t("schema.decimalsAllowed")}
                                checked={field.integer}
                                onChange={(integer) => update(field.key, { integer })}
                              />
                            </>
                          ) : null}
                          {field.type === "media" ? (
                            <Field label={t("media.accepts")} htmlFor={id("accept")} error={at("accept")}>
                              <Select
                                id={id("accept")}
                                aria-label={t("media.accepts")}
                                className="w-full"
                                value={field.accept}
                                options={acceptOptions(t)}
                                onChange={(accept) => update(field.key, { accept })}
                              />
                            </Field>
                          ) : null}
                          {field.type === "reference" ? (
                            <Field label={t("editor.collection")} htmlFor={id("collection")} error={at("collection")}>
                              <Select
                                id={id("collection")}
                                aria-label={t("editor.collection")}
                                className="w-full"
                                value={field.collection || null}
                                placeholder={
                                  referenceOptions.length ? t("schema.choose") : t("schema.noOtherCollections")
                                }
                                options={referenceOptions}
                                invalid={Boolean(at("collection"))}
                                onChange={(target) => update(field.key, { collection: target })}
                              />
                            </Field>
                          ) : null}
                          <Toggle
                            id={id("required")}
                            label={t("schema.required")}
                            hint={field.required ? t("schema.requiredOn") : t("schema.requiredOff")}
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
                            {t("schema.removeField")}
                          </Button>
                          <span className="flex-1" />
                          <Button
                            variant="ghost-muted"
                            size="sm"
                            icon
                            aria-label={t("schema.moveUp")}
                            disabled={index === 0}
                            onClick={() => move(index, -1)}
                          >
                            <ArrowUpIcon />
                          </Button>
                          <Button
                            variant="ghost-muted"
                            size="sm"
                            icon
                            aria-label={t("schema.moveDown")}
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
            <section className="mt-4 flex items-center justify-between gap-4 border-line border-t pt-6 max-md:flex-col max-md:items-start">
              <div className="min-w-0">
                <h2 className="m-0 font-medium text-sm">{t("schema.delete")}</h2>
                <p className="m-0 mt-1 text-fg-muted [overflow-wrap:anywhere]">
                  {entryCount === undefined
                    ? t("schema.deleteLede", { name: collection.name })
                    : t("schema.deleteLedeCount", { name: collection.name, count: entryCount })}
                </p>
              </div>
              <Button variant="danger" onClick={() => setConfirmDelete(true)}>
                {t("schema.delete")}
              </Button>
            </section>
          ) : null}
        </div>
      </div>
      {collection ? (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={t("schema.deleteTitle")}
          description={t("schema.deleteBody", { name: collection.name })}
          confirmLabel={t("schema.delete")}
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
