import type { Collection, Entry, FieldDefinition } from "./api";

/** The value an entry is listed and searched by: its first non-empty text field, else its slug. */
export const entryTitle = (entry: Pick<Entry, "slug" | "data">, collection: Pick<Collection, "fields"> | undefined) => {
  for (const field of collection?.fields ?? []) {
    const value = entry.data[field.name];
    if (field.type === "text" && typeof value === "string" && value.trim()) return value.trim();
  }
  return entry.slug;
};

/** The text field whose value becomes the entry slug until the slug is edited by hand. */
export const titleField = (fields: ReadonlyArray<FieldDefinition>) => fields.find((field) => field.type === "text");

/** Form state for one field: strings for inputs, booleans for switches. */
export type FormValue = string | boolean;
export type FormValues = Record<string, FormValue>;

export const toFormValues = (fields: ReadonlyArray<FieldDefinition>, data: Record<string, unknown>): FormValues =>
  Object.fromEntries(
    fields.map((field) => {
      const value = data[field.name];
      if (field.type === "boolean") return [field.name, value === true];
      if (field.type === "number") return [field.name, typeof value === "number" ? String(value) : ""];
      if (field.type === "date") return [field.name, typeof value === "string" ? value : ""];
      return [field.name, typeof value === "string" ? value : ""];
    }),
  );

/**
 * Converts form state into the entry data the API validates. Empty optional fields become null;
 * empty required fields are sent as-is so the API reports them inline.
 */
export const toEntryData = (fields: ReadonlyArray<FieldDefinition>, values: FormValues) =>
  Object.fromEntries(
    fields.map((field) => {
      const value = values[field.name];
      if (field.type === "boolean") return [field.name, value === true];
      const text = typeof value === "string" ? value : "";
      if (text === "") return [field.name, field.required && field.type !== "number" ? "" : null];
      if (field.type === "number") {
        const number = Number(text);
        return [field.name, Number.isFinite(number) ? number : text];
      }
      return [field.name, text];
    }),
  );
