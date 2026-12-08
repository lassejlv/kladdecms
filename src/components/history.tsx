import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type DiffPart, diffLines, diffWords, sameJson } from "../domain/diff";
import { useI18n } from "../i18n/context";
import type { MessageKey, Translate } from "../i18n/translate";
import {
  ApiError,
  api,
  type CollectionSnapshot,
  type Commit,
  type CommitSummary,
  type EntrySnapshot,
  type FieldDefinition,
  type Page,
} from "../lib/api";
import { cn } from "../lib/cn";
import { errorText } from "../lib/errors";
import { formatDateTime, timeAgo } from "../lib/text";
import { ChevronRightIcon } from "./icons";
import { BarTitle, PageBar } from "./page-bar";
import { Badge, StatusBadge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { Select } from "./ui/select";

export const shortId = (id: string) => id.slice(0, 7);

const labelOf = (name: string, fields: ReadonlyArray<FieldDefinition>, t: Translate) => {
  if (name === "slug") return t("history.slug");
  if (name === "name") return t("schema.name");
  const field = fields.find((candidate) => candidate.name === name);
  return field?.label || name;
};

/** A commit's message, or one written from what it did: "Edited Title and Body", "Published". */
export const commitLabel = (commit: CommitSummary, fields: ReadonlyArray<FieldDefinition>, t: Translate) => {
  if (commit.message) return commit.message;
  switch (commit.op) {
    case "create":
      return t("history.created");
    case "publish":
      return t("history.published");
    case "unpublish":
      return t("history.unpublished");
    case "delete":
      return t("history.deleted");
    case "merge":
      return t("history.merged");
    case "restore":
      return t("history.restored", { id: commit.sourceId ? shortId(commit.sourceId) : "" });
    default:
      if (commit.fields.length === 0) return t("history.saved");
      return t("history.edited", {
        fields: new Intl.ListFormat(t.locale, { type: "conjunction" }).format(
          commit.fields.map((name) => labelOf(name, fields, t)),
        ),
      });
  }
};

export const commitMeta = (commit: CommitSummary, t: Translate) =>
  `${commit.author?.name || t("history.imported")} · ${timeAgo(commit.updatedAt, t.locale)}`;

/** One version in a list: what it did, who and when, and its short id. */
export function CommitRowBody({
  commit,
  fields,
  current,
}: {
  readonly commit: CommitSummary;
  readonly fields: ReadonlyArray<FieldDefinition>;
  readonly current?: boolean;
}) {
  const { t } = useI18n();
  return (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-fg">{commitLabel(commit, fields, t)}</span>
        {current ? <Badge>{t("history.current")}</Badge> : null}
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-fg-subtle text-xs">
        <span className="min-w-0 truncate">{commitMeta(commit, t)}</span>
        <span aria-hidden="true">·</span>
        <code className="font-mono">{shortId(commit.id)}</code>
      </span>
    </>
  );
}

export const commitRowClass =
  "flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-item bg-transparent px-2.5 py-2 text-left no-underline hover:bg-fill focus-visible:ring-3 focus-visible:ring-ring";

/**
 * The history of one document: its versions on the left, newest first, and on the right what the
 * selected version changed, against its parent or any other version. Restore writes the selected
 * version back as a new commit.
 */
export function HistoryView({
  kind,
  crumbs,
  fields,
  load,
  restore,
  restoreBody,
  initial,
}: {
  readonly kind: "entry" | "collection";
  /** The version to show first; the newest when absent. */
  readonly initial?: string | undefined;
  /** Breadcrumb links before "History". */
  readonly crumbs: ReactNode;
  /** The current schema, for field labels. */
  readonly fields: ReadonlyArray<FieldDefinition>;
  readonly load: (cursor?: string) => Promise<Page<CommitSummary>>;
  readonly restore: (commit: CommitSummary) => Promise<void>;
  readonly restoreBody: string;
}) {
  const { t, locale } = useI18n();
  const [commits, setCommits] = useState<ReadonlyArray<CommitSummary>>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(initial ?? null);
  const [baseChoice, setBaseChoice] = useState<string>("parent");
  const [snapshots, setSnapshots] = useState<Readonly<Record<string, Commit>>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const more = async (from?: string) => {
    setLoading(true);
    try {
      const page = await load(from);
      setCommits((previous) => (from ? [...previous, ...page.data] : page.data));
      setCursor(page.nextCursor);
      if (!from) setSelectedId((previous) => previous ?? page.data[0]?.id ?? null);
    } catch (cause) {
      setError(cause instanceof ApiError ? errorText(cause, t) : t("history.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: loads the first page once.
  useEffect(() => {
    void more();
  }, []);

  const selected = commits.find((commit) => commit.id === selectedId);
  const baseId = baseChoice === "parent" ? (selected?.parentId ?? null) : baseChoice;

  useEffect(() => {
    const missing = [selectedId, baseId].filter((id): id is string => Boolean(id) && !snapshots[id as string]);
    if (missing.length === 0) return;
    let cancelled = false;
    Promise.all(missing.map((id) => api.commit(id)))
      .then((loaded) => {
        if (cancelled) return;
        setSnapshots((previous) => ({
          ...previous,
          ...Object.fromEntries(loaded.map((commit) => [commit.id, commit])),
        }));
      })
      .catch((cause) => setError(cause instanceof ApiError ? errorText(cause, t) : t("history.loadFailed")));
    return () => {
      cancelled = true;
    };
  }, [selectedId, baseId, snapshots, t]);

  const after = selectedId ? snapshots[selectedId] : undefined;
  const before = baseId ? snapshots[baseId] : undefined;
  const ready = after !== undefined && (baseId === null || before !== undefined);
  const latest = commits[0];

  const baseOptions = useMemo(
    () => [
      { value: "parent", label: t("history.previousVersion") },
      ...commits
        .filter((commit) => commit.id !== selectedId)
        .map((commit) => ({ value: commit.id, label: `${shortId(commit.id)} · ${commitLabel(commit, fields, t)}` })),
    ],
    [commits, selectedId, fields, t],
  );

  const confirmRestore = async () => {
    if (!selected) return;
    setRestoring(true);
    try {
      await restore(selected);
    } catch (cause) {
      setRestoring(false);
      setConfirming(false);
      setError(cause instanceof ApiError ? errorText(cause, t) : t("history.restoreFailed"));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageBar
        actions={
          selected && latest && selected.id !== latest.id ? (
            <Button variant="primary" onClick={() => setConfirming(true)}>
              {t("history.restore")}
            </Button>
          ) : null
        }
      >
        <span className="contents max-md:hidden">
          {crumbs}
          <ChevronRightIcon className="size-3.5 shrink-0 text-fg-icon" />
        </span>
        <BarTitle>{t("history.title")}</BarTitle>
      </PageBar>

      <div className="flex min-h-0 flex-1 max-md:flex-col">
        <nav
          aria-label={t("history.versions")}
          className="w-inspector shrink-0 overflow-y-auto overscroll-contain border-line border-r p-2 max-md:max-h-[38dvh] max-md:w-full max-md:border-r-0 max-md:border-b"
        >
          <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
            {commits.map((commit) => (
              <li key={commit.id}>
                <button
                  type="button"
                  aria-current={commit.id === selectedId ? "true" : undefined}
                  className={cn(commitRowClass, commit.id === selectedId && "bg-fill-selected hover:bg-fill-selected")}
                  onClick={() => {
                    setSelectedId(commit.id);
                    setBaseChoice("parent");
                  }}
                >
                  <CommitRowBody commit={commit} fields={fields} current={commit.id === latest?.id} />
                </button>
              </li>
            ))}
          </ol>
          {loading && commits.length === 0 ? (
            <div className="flex flex-col gap-1 p-1">
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="h-12 rounded-item bg-fill" />
              ))}
            </div>
          ) : null}
          {cursor ? (
            <Button variant="ghost-muted" className="mt-1 w-full" loading={loading} onClick={() => void more(cursor)}>
              {t("history.older")}
            </Button>
          ) : null}
        </nav>

        <div className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-12 py-10 max-md:px-4 max-md:pt-6 max-md:pb-[calc(2rem+env(safe-area-inset-bottom))]">
          <div className="mx-auto flex max-w-content flex-col gap-6">
            {error ? (
              <p role="alert" className="m-0 rounded-card bg-danger/12 px-3.5 py-2.5 text-danger">
                {error}
              </p>
            ) : null}
            {selected ? (
              <header className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <h2 className="m-0 font-medium text-lg [overflow-wrap:anywhere]">
                    {commitLabel(selected, fields, t)}
                  </h2>
                  <p className="m-0 text-fg-muted">
                    {selected.author?.name || t("history.imported")} ·{" "}
                    <time dateTime={selected.updatedAt}>{formatDateTime(selected.updatedAt, locale)}</time> ·{" "}
                    <code className="font-mono text-compact">{shortId(selected.id)}</code>
                  </p>
                </div>
                <div className="flex items-center gap-2 max-md:flex-wrap">
                  <span className="shrink-0 text-fg-muted">{t("history.comparedWith")}</span>
                  <Select
                    size="sm"
                    value={baseChoice}
                    onChange={setBaseChoice}
                    options={baseOptions}
                    aria-label={t("history.comparedWith")}
                    className="w-auto max-w-80"
                  />
                </div>
              </header>
            ) : null}
            {selected && ready ? (
              kind === "entry" ? (
                <EntryDiff
                  fields={fields}
                  before={before?.snapshot as EntrySnapshot | undefined}
                  after={after.snapshot as EntrySnapshot}
                />
              ) : (
                <CollectionDiff
                  before={before?.snapshot as CollectionSnapshot | undefined}
                  after={after.snapshot as CollectionSnapshot}
                />
              )
            ) : selected ? (
              <div className="flex flex-col gap-3">
                <div className="h-5 w-40 rounded-item bg-fill" />
                <div className="h-24 rounded-card bg-fill" />
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("history.restoreTitle", { id: selected ? shortId(selected.id) : "" })}
        description={restoreBody}
        footer={
          <>
            <Button variant="ghost-muted" onClick={() => setConfirming(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" loading={restoring} onClick={() => void confirmRestore()}>
              {t("history.restore")}
            </Button>
          </>
        }
      />
    </div>
  );
}

const isEmpty = (value: unknown) => value === undefined || value === null || value === "";

/** One changed field: its label, an optional added/removed badge, and the change below. */
function Change({
  label,
  badge,
  children,
}: {
  readonly label: string;
  readonly badge?: "added" | "removed" | "moved";
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const badges = {
    added: ["success", "history.added"],
    removed: ["danger", "history.removed"],
    moved: ["neutral", "history.moved"],
  } as const satisfies Record<string, readonly [string, MessageKey]>;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="m-0 flex min-w-0 items-center gap-2 font-medium text-sm">
        <span className="min-w-0 truncate">{label}</span>
        {badge ? <Badge tone={badges[badge][0]}>{t(badges[badge][1])}</Badge> : null}
      </h3>
      <div className="rounded-card bg-ground px-4 py-3 shadow-[inset_0_0_0_1px_var(--line)]">{children}</div>
    </section>
  );
}

function Empty() {
  const { t } = useI18n();
  return <span className="text-fg-subtle">{t("history.empty")}</span>;
}

/** Inline word diff for a single-line value. */
function WordDiff({ before, after }: { readonly before: string; readonly after: string }) {
  return (
    <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
      <Parts parts={diffWords(before, after)} strike />
    </p>
  );
}

function Parts({ parts, strike }: { readonly parts: ReadonlyArray<DiffPart>; readonly strike?: boolean }) {
  return parts.map((part, index) => {
    const key = `${index}-${part.type}`;
    if (part.type === "equal") return <span key={key}>{part.value}</span>;
    return part.type === "delete" ? (
      <del
        key={key}
        className={cn(
          "rounded-[3px] bg-diff-removed px-px text-fg",
          strike ? "line-through decoration-fg-muted" : "no-underline",
        )}
      >
        {part.value}
      </del>
    ) : (
      <ins key={key} className="rounded-[3px] bg-diff-inserted px-px text-fg no-underline">
        {part.value}
      </ins>
    );
  });
}

/** Splits diff runs at line breaks: one list of runs per line. */
const splitLines = (parts: ReadonlyArray<DiffPart>): DiffPart[][] => {
  const rows: DiffPart[][] = [[]];
  for (const part of parts) {
    part.value.split("\n").forEach((piece, index) => {
      if (index > 0) rows.push([]);
      if (piece) rows[rows.length - 1]?.push({ type: part.type, value: piece });
    });
  }
  if (rows.length > 1 && rows.at(-1)?.length === 0) rows.pop();
  return rows;
};

type Row = { readonly tone?: "added" | "removed"; readonly parts: ReadonlyArray<DiffPart> } | { readonly fold: number };

const contextLines = 2;

/**
 * Line diff for long text: removed and added lines with word highlights inside them, and unchanged
 * runs folded down to two lines of context on each side.
 */
function LineDiff({ before, after }: { readonly before: string; readonly after: string }) {
  const { t } = useI18n();
  const rows: Row[] = [];
  const parts = diffLines(before, after);
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (!part) continue;
    if (part.type === "equal") {
      const lines = splitLines([part]);
      const head = index === 0 ? [] : lines.slice(0, contextLines);
      const tail = index === parts.length - 1 ? [] : lines.slice(-contextLines);
      const hidden = lines.length - head.length - tail.length;
      if (hidden <= 1) rows.push(...lines.map((line) => ({ parts: line })));
      else
        rows.push(...head.map((line) => ({ parts: line })), { fold: hidden }, ...tail.map((line) => ({ parts: line })));
      continue;
    }
    const next = parts[index + 1];
    const removed = part.type === "delete" ? part.value : "";
    const added = part.type === "insert" ? part.value : next?.type === "insert" ? next.value : "";
    if (part.type === "delete" && next?.type === "insert") index++;
    const words = removed && added ? diffWords(removed, added) : undefined;
    if (removed) {
      const runs = words ? words.filter((run) => run.type !== "insert") : [{ type: "equal" as const, value: removed }];
      rows.push(...splitLines(runs).map((line) => ({ tone: "removed" as const, parts: line })));
    }
    if (added) {
      const runs = words ? words.filter((run) => run.type !== "delete") : [{ type: "equal" as const, value: added }];
      rows.push(...splitLines(runs).map((line) => ({ tone: "added" as const, parts: line })));
    }
  }
  return (
    <div className="-mx-4 -my-3 flex flex-col py-1.5">
      {rows.map((row, index) =>
        "fold" in row ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity beyond their position.
          <p key={index} className="m-0 py-1 pl-6 text-fg-subtle text-xs">
            {t("history.unchangedLines", { count: row.fold })}
          </p>
        ) : (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity beyond their position.
            key={index}
            className={cn(
              "grid grid-cols-[24px_minmax(0,1fr)] pr-4",
              row.tone === "added" && "bg-diff-inserted-line",
              row.tone === "removed" && "bg-diff-removed-line",
            )}
          >
            <span aria-hidden="true" className="select-none text-center font-mono text-fg-subtle">
              {row.tone === "added" ? "+" : row.tone === "removed" ? "−" : ""}
            </span>
            <p className="m-0 min-h-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
              <Parts parts={row.parts} />
            </p>
          </div>
        ),
      )}
    </div>
  );
}

/** A non-text value before and after: old → new. */
function ValueChange({ before, after }: { readonly before: ReactNode; readonly after: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <del className="min-w-0 rounded-[4px] bg-diff-removed px-1.5 text-fg no-underline [overflow-wrap:anywhere]">
        {before}
      </del>
      <ChevronRightIcon className="size-3.5 shrink-0 text-fg-icon" />
      <ins className="min-w-0 rounded-[4px] bg-diff-inserted px-1.5 text-fg no-underline [overflow-wrap:anywhere]">
        {after}
      </ins>
    </div>
  );
}

function useFormatValue() {
  const { t, locale } = useI18n();
  return (field: FieldDefinition | undefined, value: unknown): ReactNode => {
    if (isEmpty(value)) return <Empty />;
    if (typeof value === "boolean") return value ? t("history.yes") : t("history.no");
    if (typeof value === "number") return new Intl.NumberFormat(locale).format(value);
    if (field?.type === "date" && typeof value === "string" && !Number.isNaN(Date.parse(value))) {
      return formatDateTime(value, locale);
    }
    if (typeof value === "string") {
      return field?.type === "reference" || field?.type === "media" ? (
        <code className="font-mono text-compact">{value}</code>
      ) : (
        value
      );
    }
    return <code className="font-mono text-compact">{JSON.stringify(value)}</code>;
  };
}

function TextChange({
  before,
  after,
  long,
}: {
  readonly before: unknown;
  readonly after: unknown;
  readonly long: boolean;
}) {
  const a = typeof before === "string" ? before : "";
  const b = typeof after === "string" ? after : "";
  return long ? <LineDiff before={a} after={b} /> : <WordDiff before={a} after={b} />;
}

/** What changed in an entry between two versions, field by field; `before` absent means it was created. */
export function EntryDiff({
  fields,
  before,
  after,
}: {
  readonly fields: ReadonlyArray<FieldDefinition>;
  readonly before: EntrySnapshot | undefined;
  readonly after: EntrySnapshot;
}) {
  const { t } = useI18n();
  const format = useFormatValue();
  const changes: ReactNode[] = [];
  if (before?.slug !== after.slug) {
    changes.push(
      <Change key="slug" label={t("history.slug")}>
        {before ? (
          <ValueChange
            before={<code className="font-mono text-compact">{before.slug}</code>}
            after={<code className="font-mono text-compact">{after.slug}</code>}
          />
        ) : (
          <code className="font-mono text-compact">{after.slug}</code>
        )}
      </Change>,
    );
  }
  if (before && before.status !== after.status) {
    changes.push(
      <Change key="status" label={t("history.status")}>
        <div className="flex items-center gap-2">
          <StatusBadge status={before.status} />
          <ChevronRightIcon className="size-3.5 shrink-0 text-fg-icon" />
          <StatusBadge status={after.status} />
        </div>
      </Change>,
    );
  }
  const names = [
    ...fields.map((field) => field.name),
    ...new Set([...Object.keys(before?.data ?? {}), ...Object.keys(after.data)]),
  ].filter((name, index, all) => all.indexOf(name) === index);
  for (const name of names) {
    const field = fields.find((candidate) => candidate.name === name);
    const a = before?.data[name];
    const b = after.data[name];
    if ((isEmpty(a) && isEmpty(b)) || sameJson(a, b)) continue;
    const label = field?.label || name;
    const text = field === undefined || field.type === "text" || field.type === "markdown" || field.type === "slug";
    const textual = text && (typeof a === "string" || isEmpty(a)) && (typeof b === "string" || isEmpty(b));
    changes.push(
      <Change key={name} label={label} badge={isEmpty(a) ? "added" : isEmpty(b) ? "removed" : undefined}>
        {textual && !isEmpty(a) && !isEmpty(b) ? (
          <TextChange before={a} after={b} long={field?.type === "markdown"} />
        ) : isEmpty(a) ? (
          <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{format(field, b)}</p>
        ) : isEmpty(b) ? (
          <p className="m-0 whitespace-pre-wrap text-fg-muted [overflow-wrap:anywhere]">{format(field, a)}</p>
        ) : (
          <ValueChange before={format(field, a)} after={format(field, b)} />
        )}
      </Change>,
    );
  }
  if (changes.length === 0) return <p className="m-0 text-fg-muted">{t("history.noChanges")}</p>;
  return <>{changes}</>;
}

const mediaKinds = {
  image: "media.kindImage",
  video: "media.kindVideo",
  audio: "media.kindAudio",
  document: "media.kindDocument",
} as const satisfies Record<string, MessageKey>;

/** A field definition in one line: "Text · Required · Max 120". */
function useDescribeField() {
  const { t } = useI18n();
  return (field: FieldDefinition, withLabel = false) => {
    const parts: string[] = [t(`types.${field.type}` as MessageKey)];
    if (withLabel && field.label) parts.unshift(field.label);
    if (field.required) parts.push(t("schema.required"));
    if (field.type === "text" && field.maxLength) parts.push(t("history.maxLength", { count: field.maxLength }));
    if (field.type === "number") {
      if (field.integer) parts.push(t("schema.wholeNumbers"));
      if (field.min !== undefined) parts.push(`${t("schema.min")} ${field.min}`);
      if (field.max !== undefined) parts.push(`${t("schema.max")} ${field.max}`);
    }
    if (field.type === "reference") parts.push(`→ ${field.collection}`);
    if (field.type === "media" && field.accept) parts.push(t(mediaKinds[field.accept]));
    return parts.join(" · ");
  };
}

/** What changed in a collection's schema: its name, and fields added, removed, changed or moved. */
export function CollectionDiff({
  before,
  after,
}: {
  readonly before: CollectionSnapshot | undefined;
  readonly after: CollectionSnapshot;
}) {
  const { t } = useI18n();
  const describe = useDescribeField();
  const changes: ReactNode[] = [];
  if (before && before.name !== after.name) {
    changes.push(
      <Change key=":name" label={t("schema.name")}>
        <WordDiff before={before.name} after={after.name} />
      </Change>,
    );
  }
  const old = before?.fields ?? [];
  const names = [...after.fields, ...old]
    .map((field) => field.name)
    .filter((name, index, all) => all.indexOf(name) === index);
  for (const name of names) {
    const a = old.findIndex((field) => field.name === name);
    const b = after.fields.findIndex((field) => field.name === name);
    const was = old[a];
    const now = after.fields[b];
    const label = (now ?? was)?.label || name;
    if (!was && now) {
      changes.push(
        <Change key={name} label={label} badge="added">
          {describe(now)}
        </Change>,
      );
    } else if (was && !now) {
      changes.push(
        <Change key={name} label={label} badge="removed">
          <span className="text-fg-muted">{describe(was)}</span>
        </Change>,
      );
    } else if (was && now && !sameJson(was, now)) {
      changes.push(
        <Change key={name} label={label}>
          <WordDiff before={describe(was, was.label !== now.label)} after={describe(now, was.label !== now.label)} />
        </Change>,
      );
    } else if (was && now && a !== b && before) {
      changes.push(
        <Change key={name} label={label} badge="moved">
          {t("history.movedTo", { from: a + 1, to: b + 1 })}
        </Change>,
      );
    }
  }
  if (changes.length === 0) return <p className="m-0 text-fg-muted">{t("history.noChanges")}</p>;
  return <>{changes}</>;
}
