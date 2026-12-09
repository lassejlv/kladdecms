import { sameJson } from "./diff";
import type { FieldDefinition } from "./fields";
import type { CollectionSnapshot, EntrySnapshot, Snapshot } from "./history";

/** How a conflict is settled: main's value, the branch's, or a value typed in. */
export type Resolution = { readonly pick: "ours" | "theirs" } | { readonly value: unknown };
/** Per document key (`entry:<id>`), per field name; `*` settles a delete-versus-change conflict. */
export type Resolutions = Readonly<Record<string, Readonly<Record<string, Resolution>>>>;

export interface FieldMerge {
  readonly name: string;
  readonly base: unknown;
  readonly ours: unknown;
  readonly theirs: unknown;
  /** theirs/ours: only that side changed it; same: both changed it alike; conflict: both changed it differently. */
  readonly status: "unchanged" | "ours" | "theirs" | "same" | "conflict";
  readonly resolution?: Resolution | undefined;
}

export interface DocInput {
  readonly kind: "entry" | "collection";
  readonly targetId: string;
  /** Main's version when the branch copied it; absent when the branch created the document. */
  readonly base: Snapshot | undefined;
  /** Main's version now; absent when it isn't on main. */
  readonly ours: Snapshot | undefined;
  /** The branch's version; absent when the branch deleted it. */
  readonly theirs: Snapshot | undefined;
  /** Whether main changed the document since the branch copied it. */
  readonly mainMoved: boolean;
}

export interface DocPlan {
  readonly key: string;
  readonly kind: "entry" | "collection";
  readonly targetId: string;
  readonly change: "added" | "changed" | "deleted" | "none";
  readonly fields: ReadonlyArray<FieldMerge>;
  /** A document deleted on one side and changed on the other: `*` resolves it. */
  readonly docConflict?: "deleted-on-main" | "changed-on-main" | undefined;
  readonly docResolution?: Resolution | undefined;
  /** What main gets; undefined deletes it (when change is "deleted"). */
  readonly result: Snapshot | undefined;
  readonly ours: Snapshot | undefined;
  readonly theirs: Snapshot | undefined;
  /** Conflicts without a resolution. */
  readonly unresolved: number;
}

const empty = (value: unknown) => (value === undefined || value === "" ? null : value);
const same = (a: unknown, b: unknown) => sameJson(empty(a), empty(b));

/** Three-way merge of one value. */
export const merge3 = (base: unknown, ours: unknown, theirs: unknown): FieldMerge["status"] => {
  if (same(ours, theirs)) return same(base, theirs) ? "unchanged" : "same";
  if (same(ours, base)) return "theirs";
  if (same(theirs, base)) return "ours";
  return "conflict";
};

const pick = (field: Pick<FieldMerge, "ours" | "theirs" | "status">, resolution: Resolution | undefined) => {
  if (field.status === "ours") return { value: field.ours, settled: true };
  if (field.status !== "conflict") return { value: field.theirs, settled: true };
  if (!resolution) return { value: undefined, settled: false };
  if ("value" in resolution) return { value: resolution.value, settled: true };
  return { value: resolution.pick === "ours" ? field.ours : field.theirs, settled: true };
};

const isEntry = (snapshot: Snapshot): snapshot is EntrySnapshot => "data" in snapshot;

/** The named parts of a document that merge independently: slug and data keys, or name and field definitions. */
const partsOf = (snapshot: Snapshot | undefined): Record<string, unknown> => {
  if (!snapshot) return {};
  if (isEntry(snapshot)) return { slug: snapshot.slug, ...snapshot.data };
  return { name: snapshot.name, ...Object.fromEntries(snapshot.fields.map((field) => [field.name, field])) };
};

const orderOf = (...snapshots: Array<Snapshot | undefined>) => [
  ...new Set(snapshots.flatMap((snapshot) => Object.keys(partsOf(snapshot)))),
];

/** Rebuilds a snapshot from merged parts, taking publish state from the branch. */
const assemble = (
  template: Snapshot,
  ours: Snapshot | undefined,
  parts: Record<string, unknown>,
  order: ReadonlyArray<string>,
): Snapshot => {
  if (isEntry(template)) {
    const { slug, ...data } = parts;
    const main = ours && isEntry(ours) ? ours : undefined;
    const keepDate = template.status === "published" && main?.status === "published";
    return {
      slug: String(slug),
      status: template.status,
      publishedAt: keepDate ? main.publishedAt : template.publishedAt,
      data: Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)),
    };
  }
  const collection = template as CollectionSnapshot;
  return {
    slug: collection.slug,
    project: collection.project ?? (ours as CollectionSnapshot | undefined)?.project,
    name: String(parts.name),
    fields: order.filter((name) => name !== "name" && parts[name]).map((name) => parts[name] as FieldDefinition),
  };
};

/** Works out what merging one branch document into main does, applying any resolutions given. */
export const planDoc = (input: DocInput, resolutions: Resolutions = {}): DocPlan => {
  const key = `${input.kind}:${input.targetId}`;
  const given = resolutions[key] ?? {};
  const base = { key, kind: input.kind, targetId: input.targetId, ours: input.ours, theirs: input.theirs };
  const nothing = { ...base, change: "none" as const, fields: [], result: input.ours, unresolved: 0 };
  const theirs = input.theirs;

  if (!input.base) {
    if (!theirs) return nothing;
    const parts = partsOf(theirs);
    return {
      ...base,
      change: "added",
      fields: Object.entries(parts).map(([name, value]) => ({
        name,
        base: undefined,
        ours: undefined,
        theirs: value,
        status: "theirs" as const,
      })),
      result: theirs,
      unresolved: 0,
    };
  }
  if (!input.ours) {
    if (!theirs) return nothing;
    const resolution = given["*"];
    const restore = resolution && "pick" in resolution && resolution.pick === "theirs";
    return {
      ...base,
      change: restore ? "added" : "none",
      fields: [],
      docConflict: "deleted-on-main",
      docResolution: resolution,
      result: restore ? theirs : undefined,
      unresolved: resolution ? 0 : 1,
    };
  }
  if (!theirs) {
    if (!input.mainMoved) return { ...base, change: "deleted", fields: [], result: undefined, unresolved: 0 };
    const resolution = given["*"];
    const remove = resolution && "pick" in resolution && resolution.pick === "theirs";
    return {
      ...base,
      change: remove ? "deleted" : "none",
      fields: [],
      docConflict: "changed-on-main",
      docResolution: resolution,
      result: remove ? undefined : input.ours,
      unresolved: resolution ? 0 : 1,
    };
  }

  const [b, o, t] = [partsOf(input.base), partsOf(input.ours), partsOf(theirs)];
  const order = orderOf(theirs, input.ours, input.base);
  const fields = order.map((name): FieldMerge => {
    const status = input.mainMoved
      ? merge3(b[name], o[name], t[name])
      : same(o[name], t[name])
        ? "unchanged"
        : "theirs";
    return { name, base: b[name], ours: o[name], theirs: t[name], status, resolution: given[name] };
  });
  let unresolved = 0;
  const parts: Record<string, unknown> = {};
  for (const field of fields) {
    const { value, settled } = pick(field, field.resolution);
    if (!settled) unresolved++;
    parts[field.name] = settled ? value : field.ours;
  }
  const result = assemble(theirs, input.ours, parts, order);
  const changed = !sameJson(result, input.ours);
  return { ...base, change: changed ? "changed" : "none", fields, result, unresolved };
};
