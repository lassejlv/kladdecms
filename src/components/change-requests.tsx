import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type FormEvent, Fragment, type ReactNode, useMemo, useState } from "react";
import type { CollectionSnapshot, EntrySnapshot } from "../domain/history";
import { type DocPlan, planDoc, type Resolution, type Resolutions } from "../domain/merge";
import { useI18n } from "../i18n/context";
import {
  ApiError,
  api,
  type ChangeRequest,
  type ChangeRequestDoc,
  type ChangeRequestStatus,
  type FieldDefinition,
} from "../lib/api";
import { cn } from "../lib/cn";
import { entryTitle } from "../lib/entry";
import { errorText } from "../lib/errors";
import { formatDateTime, relativeTime, timeAgo } from "../lib/text";
import { CollectionDiff, EntryDiff } from "./history";
import { BranchIcon, CheckIcon, ChevronRightIcon, MoreHorizontalIcon } from "./icons";
import { BarTitle, PageBar } from "./page-bar";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { Field, Input, Textarea } from "./ui/field";
import { Menu, MenuItem } from "./ui/menu";

export function RequestStatusBadge({ status }: { readonly status: ChangeRequestStatus }) {
  const { t } = useI18n();
  const tone = status === "open" ? "info" : status === "merged" ? "success" : "neutral";
  return <Badge tone={tone}>{t(`request.status.${status}`)}</Badge>;
}

/** Opens a change request for a branch and goes to it. */
export function OpenRequestDialog({
  branch,
  open,
  onOpenChange,
}: {
  readonly branch: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    setPending(true);
    setError(undefined);
    try {
      const request = await api.openChangeRequest({ branch, title: title.trim(), description: description.trim() });
      onOpenChange(false);
      await router.invalidate({ sync: true });
      await navigate({ to: "/change-requests/$number", params: { number: String(request.number) } });
    } catch (cause) {
      setError(cause instanceof ApiError ? errorText(cause, t) : t("request.openFailed"));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      width="w-[480px]"
      title={t("request.openTitle")}
      description={t("request.openBody", { branch })}
      footer={
        <>
          <Button variant="ghost-muted" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={pending} disabled={!title.trim()} onClick={() => void submit()}>
            {t("request.open")}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label={t("request.title")} htmlFor="request-title" error={error}>
          <Input id="request-title" value={title} autoFocus onChange={(event) => setTitle(event.target.value)} />
        </Field>
        <Field label={t("request.description")} htmlFor="request-description" help={t("field.optional")}>
          <Textarea
            id="request-description"
            rows={4}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
      </form>
    </Dialog>
  );
}

const labelOf = (doc: ChangeRequestDoc) => {
  const snapshot = doc.result ?? doc.theirs ?? doc.ours;
  if (!snapshot) return doc.targetId;
  if (doc.kind === "collection") return (snapshot as CollectionSnapshot).name;
  return entryTitle(snapshot as EntrySnapshot, doc.collection ?? undefined);
};

const valueText = (value: unknown) =>
  value === undefined || value === null || value === ""
    ? ""
    : typeof value === "string"
      ? value
      : typeof value === "object" && value && "type" in value
        ? `${(value as FieldDefinition).label || (value as FieldDefinition).name} · ${(value as FieldDefinition).type}`
        : JSON.stringify(value);

/** A choice between main's value, the branch's value and (for a field) a value typed in. */
function Choice({
  selected,
  onSelect,
  label,
  children,
}: {
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly label: string;
  readonly children?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-card bg-ground px-3.5 py-2.5 text-left shadow-[inset_0_0_0_1px_var(--line)] hover:shadow-[inset_0_0_0_1px_var(--line-strong)] focus-visible:ring-3 focus-visible:ring-ring",
        selected && "bg-fill-selected shadow-[inset_0_0_0_1px_var(--fg)] hover:shadow-[inset_0_0_0_1px_var(--fg)]",
      )}
    >
      <span className="flex items-center gap-1.5 font-medium text-sm [&_svg]:size-3.5">
        {selected ? <CheckIcon /> : null}
        {label}
      </span>
      {children}
    </button>
  );
}

function FieldConflict({
  label,
  ours,
  theirs,
  resolution,
  onResolve,
}: {
  readonly label: string;
  readonly ours: unknown;
  readonly theirs: unknown;
  readonly resolution: Resolution | undefined;
  readonly onResolve: (resolution: Resolution) => void;
}) {
  const { t } = useI18n();
  const editing = resolution !== undefined && "value" in resolution;
  const preview = (value: unknown) => (
    <span className="line-clamp-3 whitespace-pre-wrap text-fg-muted [overflow-wrap:anywhere]">
      {valueText(value) || t("history.empty")}
    </span>
  );
  const editable = typeof theirs === "string" || typeof ours === "string";
  return (
    <section className="flex flex-col gap-2 rounded-card bg-warning/8 p-3 shadow-[inset_0_0_0_1px_var(--line)]">
      <h4 className="m-0 flex items-center gap-2 font-medium text-sm">
        {label}
        <Badge tone="warning">{t("request.conflict")}</Badge>
      </h4>
      <div className="grid gap-2 sm:grid-cols-2">
        <Choice
          label={t("request.keepMain")}
          selected={resolution !== undefined && "pick" in resolution && resolution.pick === "ours"}
          onSelect={() => onResolve({ pick: "ours" })}
        >
          {preview(ours)}
        </Choice>
        <Choice
          label={t("request.useBranch")}
          selected={resolution !== undefined && "pick" in resolution && resolution.pick === "theirs"}
          onSelect={() => onResolve({ pick: "theirs" })}
        >
          {preview(theirs)}
        </Choice>
      </div>
      {editable ? (
        editing ? (
          <Textarea
            aria-label={t("request.editValue", { field: label })}
            rows={3}
            value={String((resolution as { value: unknown }).value ?? "")}
            onChange={(event) => onResolve({ value: event.target.value })}
          />
        ) : (
          <Button
            size="sm"
            variant="ghost-muted"
            className="self-start"
            onClick={() => onResolve({ value: typeof theirs === "string" ? theirs : String(ours ?? "") })}
          >
            {t("request.editInstead")}
          </Button>
        )
      ) : null}
    </section>
  );
}

function DocCard({
  doc,
  plan,
  resolutions,
  onResolve,
  readOnly,
}: {
  readonly doc: ChangeRequestDoc;
  readonly plan: DocPlan;
  readonly resolutions: Readonly<Record<string, Resolution>>;
  readonly onResolve: (field: string, resolution: Resolution) => void;
  readonly readOnly: boolean;
}) {
  const { t } = useI18n();
  const fields = doc.collection?.fields ?? [];
  const conflicts = plan.fields.filter((field) => field.status === "conflict");
  const badge = plan.docConflict || conflicts.length > 0 ? "conflict" : doc.change;
  const tones = { added: "success", changed: "info", deleted: "danger", none: "neutral", conflict: "warning" } as const;
  const fieldLabel = (name: string) =>
    name === "slug"
      ? t("history.slug")
      : name === "name"
        ? t("schema.name")
        : fields.find((field) => field.name === name)?.label || name;
  return (
    <article className="flex flex-col gap-3 rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
      <header className="flex min-w-0 items-center gap-2 px-3.5 pt-2.5">
        <span className="min-w-0 truncate font-medium">{labelOf(doc)}</span>
        <span className="shrink-0 text-fg-subtle text-xs">
          {doc.kind === "collection" ? t("request.schema") : doc.collection?.name}
        </span>
        <span className="flex-1" />
        <Badge tone={tones[badge]}>{t(`request.change.${badge}`)}</Badge>
      </header>
      <div className="flex flex-col gap-4 rounded-[calc(var(--r-shell)-3px)] bg-raised p-4 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
        {plan.docConflict ? (
          <section className="flex flex-col gap-2">
            <p className="m-0 text-fg-muted">
              {t(plan.docConflict === "deleted-on-main" ? "request.deletedOnMain" : "request.changedOnMain")}
            </p>
            {readOnly ? null : (
              <div className="grid gap-2 sm:grid-cols-2">
                <Choice
                  label={t(plan.docConflict === "deleted-on-main" ? "request.keepDeleted" : "request.keepMain")}
                  selected={
                    resolutions["*"] !== undefined &&
                    "pick" in (resolutions["*"] ?? {}) &&
                    (resolutions["*"] as { pick: string }).pick === "ours"
                  }
                  onSelect={() => onResolve("*", { pick: "ours" })}
                />
                <Choice
                  label={t(plan.docConflict === "deleted-on-main" ? "request.restoreBranch" : "request.deleteIt")}
                  selected={
                    resolutions["*"] !== undefined &&
                    "pick" in (resolutions["*"] ?? {}) &&
                    (resolutions["*"] as { pick: string }).pick === "theirs"
                  }
                  onSelect={() => onResolve("*", { pick: "theirs" })}
                />
              </div>
            )}
          </section>
        ) : null}
        {readOnly
          ? null
          : conflicts.map((field) => (
              <FieldConflict
                key={field.name}
                label={fieldLabel(field.name)}
                ours={field.ours}
                theirs={field.theirs}
                resolution={resolutions[field.name]}
                onResolve={(resolution) => onResolve(field.name, resolution)}
              />
            ))}
        {plan.change === "deleted" ? (
          <p className="m-0 text-fg-muted">
            {t(doc.kind === "entry" ? "request.entryDeleted" : "request.collectionDeleted")}
          </p>
        ) : plan.result && !plan.docConflict ? (
          doc.kind === "entry" ? (
            <EntryDiff
              fields={fields}
              before={plan.ours as EntrySnapshot | undefined}
              after={plan.result as EntrySnapshot}
            />
          ) : (
            <CollectionDiff
              before={plan.ours as CollectionSnapshot | undefined}
              after={plan.result as CollectionSnapshot}
            />
          )
        ) : null}
      </div>
    </article>
  );
}

/**
 * The documents in order, grouped by their collection's project when more than one project appears
 * (each group headed by the project's name); otherwise one group without a heading.
 */
const byProject = (docs: ReadonlyArray<ChangeRequestDoc>) => {
  const groups = new Map<
    string,
    { key: string; name: string | undefined; docs: Array<{ doc: ChangeRequestDoc; index: number }> }
  >();
  docs.forEach((doc, index) => {
    const project = doc.collection?.project;
    const key = project?.id ?? "";
    const group = groups.get(key) ?? { key, name: project?.name, docs: [] };
    group.docs.push({ doc, index });
    groups.set(key, group);
  });
  const all = [...groups.values()];
  return all.length > 1 ? all : [{ key: "all", name: undefined, docs: all.flatMap((group) => group.docs) }];
};

/** A change request: what merging does, document by document, the conversation, and the merge. */
export function RequestView({ request }: { readonly request: ChangeRequest }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [resolutions, setResolutions] = useState<Resolutions>({});
  const [comment, setComment] = useState("");
  const [pending, setPending] = useState<"merge" | "comment" | "approve" | "close" | "delete" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = request.status === "open";

  const plans = useMemo(
    () =>
      request.docs.map((doc) =>
        open
          ? planDoc(
              {
                kind: doc.kind,
                targetId: doc.targetId,
                base: doc.base,
                ours: doc.ours,
                theirs: doc.theirs,
                mainMoved: doc.mainMoved,
              },
              resolutions,
            )
          : (doc as DocPlan),
      ),
    [request.docs, resolutions, open],
  );
  const unresolved = plans.reduce((sum, plan) => sum + plan.unresolved, 0);
  const changing = plans.filter((plan) => plan.change !== "none").length;

  const run = async (kind: NonNullable<typeof pending>, action: () => Promise<unknown>) => {
    setPending(kind);
    setError(null);
    try {
      await action();
      await router.invalidate({ sync: true });
      return true;
    } catch (cause) {
      setError(cause instanceof ApiError ? errorText(cause, t) : t("request.actionFailed"));
      return false;
    } finally {
      setPending(null);
    }
  };

  const approved = request.approvals.length > 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar
        actions={
          open ? (
            <>
              <Menu
                trigger={
                  <Button icon aria-label={t("editor.moreActions")}>
                    <MoreHorizontalIcon />
                  </Button>
                }
              >
                <MenuItem onClick={() => void run("close", () => api.setChangeRequestOpen(request.number, false))}>
                  {t("request.close")}
                </MenuItem>
              </Menu>
              <Button
                onClick={() => void run("approve", () => api.approveChangeRequest(request.number))}
                loading={pending === "approve"}
              >
                {t("request.approve")}
              </Button>
              <Button variant="primary" disabled={unresolved > 0} onClick={() => setConfirming(true)}>
                {t("request.merge")}
              </Button>
            </>
          ) : request.status === "closed" && request.branchExists ? (
            <Button onClick={() => void run("close", () => api.setChangeRequestOpen(request.number, true))}>
              {t("request.reopen")}
            </Button>
          ) : request.status === "merged" && request.branchExists ? (
            <Button
              loading={pending === "delete"}
              onClick={() => void run("delete", () => api.deleteBranch(request.branch))}
            >
              {t("request.deleteBranch")}
            </Button>
          ) : null
        }
      >
        <Link
          to="/change-requests"
          search={{ status: request.status }}
          className="shrink-0 text-fg-muted no-underline hover:text-fg max-md:hidden"
        >
          {t("nav.changeRequests")}
        </Link>
        <ChevronRightIcon className="size-3.5 shrink-0 text-fg-icon max-md:hidden" />
        <BarTitle>#{request.number}</BarTitle>
      </PageBar>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        <div className="min-w-0 flex-1 px-4 py-6 md:px-12 md:py-10 lg:overflow-y-auto">
          <div className="mx-auto flex max-w-content flex-col gap-6">
            <header className="flex flex-col gap-2">
              <h2 className="m-0 font-medium text-lg [overflow-wrap:anywhere]">{request.title}</h2>
              <p className="m-0 flex flex-wrap items-center gap-2 text-fg-muted">
                <RequestStatusBadge status={request.status} />
                {request.status === "merged"
                  ? t("request.mergedLine", {
                      name: request.mergedBy?.name ?? t("history.imported"),
                      branch: request.branch,
                      when: request.mergedAt ? relativeTime(request.mergedAt, locale) : "",
                    })
                  : t("request.wantsLine", {
                      name: request.author?.name ?? t("history.imported"),
                      branch: request.branch,
                    })}
              </p>
              {request.description ? (
                <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{request.description}</p>
              ) : null}
            </header>
            {error ? (
              <p role="alert" className="m-0 rounded-card bg-danger/12 px-3.5 py-2.5 text-danger">
                {error}
              </p>
            ) : null}
            {open && unresolved > 0 ? (
              <p role="status" className="m-0 rounded-card bg-warning/12 px-3.5 py-2.5 text-warning">
                {t("request.conflictsLeft", { count: unresolved })}
              </p>
            ) : null}
            <section className="flex flex-col gap-3">
              <h3 className="m-0 font-medium text-sm">{t("request.changes", { count: request.docs.length })}</h3>
              {request.docs.length === 0 ? <p className="m-0 text-fg-muted">{t("request.noChanges")}</p> : null}
              {byProject(request.docs).map((group) => (
                <Fragment key={group.key}>
                  {group.name === undefined ? null : (
                    <h4 className="m-0 mt-2 font-medium text-fg-muted text-sm first:mt-0 [overflow-wrap:anywhere]">
                      {group.name}
                    </h4>
                  )}
                  {group.docs.map(({ doc, index }) => (
                    <DocCard
                      key={doc.key}
                      doc={doc}
                      plan={plans[index] ?? doc}
                      readOnly={!open}
                      resolutions={resolutions[doc.key] ?? {}}
                      onResolve={(field, resolution) =>
                        setResolutions((previous) => ({
                          ...previous,
                          [doc.key]: { ...previous[doc.key], [field]: resolution },
                        }))
                      }
                    />
                  ))}
                </Fragment>
              ))}
            </section>
            <section className="flex flex-col gap-3">
              <h3 className="m-0 font-medium text-sm">{t("request.conversation")}</h3>
              <ol className="m-0 flex list-none flex-col gap-3 p-0">
                {request.events.map((event) => (
                  <li key={event.id} className="flex flex-col gap-1">
                    <span className="text-fg-muted">
                      <span className="font-medium text-fg">{event.author?.name ?? t("history.imported")}</span>{" "}
                      {t(`request.event.${event.kind}`)} ·{" "}
                      <time dateTime={event.createdAt} title={formatDateTime(event.createdAt, locale)}>
                        {timeAgo(event.createdAt, locale)}
                      </time>
                    </span>
                    {event.body ? (
                      <p className="m-0 whitespace-pre-wrap rounded-card bg-ground px-3.5 py-2.5 shadow-[inset_0_0_0_1px_var(--line)] [overflow-wrap:anywhere]">
                        {event.body}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
              <form
                className="flex flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run("comment", () => api.commentOnChangeRequest(request.number, comment.trim())).then(
                    (ok) => ok && setComment(""),
                  );
                }}
              >
                <Textarea
                  aria-label={t("request.comment")}
                  placeholder={t("request.commentPlaceholder")}
                  rows={3}
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                />
                <Button type="submit" className="self-end" loading={pending === "comment"} disabled={!comment.trim()}>
                  {t("request.comment")}
                </Button>
              </form>
            </section>
          </div>
        </div>
        <aside
          aria-label={t("request.details")}
          className="flex shrink-0 flex-col gap-0.5 border-line border-t p-4 lg:w-inspector lg:overflow-y-auto lg:border-t-0 lg:border-l"
        >
          <h2 className="m-0 mb-2 font-medium text-sm">{t("request.details")}</h2>
          <Row label={t("request.branch")}>
            <span className="flex min-w-0 items-center gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-icon">
              <BranchIcon />
              <span className="truncate font-mono text-xs">{request.branch}</span>
            </span>
          </Row>
          <Row label={t("request.author")}>{request.author?.name ?? t("history.imported")}</Row>
          <Row label={t("request.opened")}>
            <time dateTime={request.createdAt}>{formatDateTime(request.createdAt, locale)}</time>
          </Row>
          <Row label={t("request.approvals")}>
            {approved ? (
              request.approvals.map((person) => person.name).join(", ")
            ) : (
              <span className="text-fg-subtle">{t("request.noApprovals")}</span>
            )}
          </Row>
        </aside>
      </div>

      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("request.mergeTitle", { number: request.number })}
        description={t("request.mergeBody", { count: changing })}
        footer={
          <>
            <Button variant="ghost-muted" onClick={() => setConfirming(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              loading={pending === "merge"}
              onClick={() =>
                void run("merge", () => api.mergeChangeRequest(request.number, resolutions)).then(() =>
                  setConfirming(false),
                )
              }
            >
              {t("request.merge")}
            </Button>
          </>
        }
      />
    </div>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid min-h-8 grid-cols-[96px_minmax(0,1fr)] items-center gap-2">
      <span className="text-fg-muted">{label}</span>
      <span className="min-w-0 truncate">{children}</span>
    </div>
  );
}
