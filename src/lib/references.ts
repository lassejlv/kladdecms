import type { ReferenceOptions } from "../components/entry-editor";
import { api, type Collection, signedIn } from "./api";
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
