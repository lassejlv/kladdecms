import type { ReferenceOptions } from "../components/entry-editor";
import { api, type Collection, type Entry, type MediaItem, signedIn } from "./api";
import { entryTitle } from "./entry";

/** Up to 100 recent entries of every collection the given collection references, fetched in parallel. */
export const loadReferences = async (
  collection: Collection | undefined,
  collections: ReadonlyArray<Collection>,
): Promise<ReferenceOptions> => {
  const targets = [
    ...new Set((collection?.fields ?? []).flatMap((field) => (field.type === "reference" ? [field.collection] : []))),
  ];
  const pages = await Promise.all(
    targets.map((target) =>
      signedIn(api.entries(target, { limit: 100 }))
        .then((page) => page.data)
        .catch(() => []),
    ),
  );
  return Object.fromEntries(
    targets.map((target, index) => [
      target,
      (pages[index] ?? []).map((entry) => ({
        value: entry.id,
        label: entryTitle(
          entry,
          collections.find((candidate) => candidate.slug === target),
        ),
      })),
    ]),
  );
};

/** The files an entry's media fields point at, by id. Deleted files are left out. */
export const loadMedia = async (
  collection: Collection | undefined,
  entry: Entry,
): Promise<Record<string, MediaItem>> => {
  const ids = (collection?.fields ?? []).flatMap((field) => {
    const value = entry.data[field.name];
    return field.type === "media" && typeof value === "string" && value ? [value] : [];
  });
  const items = await Promise.all([...new Set(ids)].map((id) => signedIn(api.mediaItem(id)).catch(() => null)));
  return Object.fromEntries(items.flatMap((item) => (item ? [[item.id, item]] : [])));
};
