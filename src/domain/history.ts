import { sameJson } from "./diff";
import type { FieldDefinition } from "./fields";

/** An entry as one commit stores it. */
export interface EntrySnapshot {
  readonly slug: string;
  readonly status: "draft" | "published";
  readonly publishedAt: string | null;
  readonly data: Record<string, unknown>;
}

/** A collection's schema as one commit stores it. */
export interface CollectionSnapshot {
  readonly slug: string;
  readonly name: string;
  readonly fields: ReadonlyArray<FieldDefinition>;
  /** The project's id; commits written before projects existed have none and count as the default project. */
  readonly project?: string | undefined;
}

export type Snapshot = EntrySnapshot | CollectionSnapshot;

/** Autosaves by one author within this window amend the same commit. */
export const coalesceWindowMs = 2 * 60 * 1000;

const isCollection = (snapshot: Snapshot): snapshot is CollectionSnapshot => "fields" in snapshot;

/**
 * Names of what changed between two versions of a document: `slug`, then data keys for an entry;
 * `name`, then field names (added, removed, changed or moved) for a collection. Publish state is not
 * listed; a commit's op says it.
 */
export const changedFields = (before: Snapshot | undefined, after: Snapshot): string[] => {
  if (!before) return [];
  const changed: string[] = [];
  if (before.slug !== after.slug) changed.push("slug");
  if (isCollection(before) && isCollection(after)) {
    if (before.name !== after.name) changed.push("name");
    const names = [...new Set([...before.fields, ...after.fields].map((field) => field.name))];
    for (const name of names) {
      const a = before.fields.findIndex((field) => field.name === name);
      const b = after.fields.findIndex((field) => field.name === name);
      if (a !== b || !sameJson(before.fields[a], after.fields[b])) changed.push(name);
    }
    return changed;
  }
  if (!isCollection(before) && !isCollection(after)) {
    for (const key of new Set([...Object.keys(before.data), ...Object.keys(after.data)])) {
      if (!sameJson(before.data[key], after.data[key])) changed.push(key);
    }
  }
  return changed;
};
