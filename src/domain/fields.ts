import { Schema } from "effect";

export const Slug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { message: "Expected a lowercase slug like my-post" }),
  Schema.isMaxLength(128),
);

const FieldName = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/, {
    message: "Expected a field name of letters, digits and underscores",
  }),
);

const base = {
  name: FieldName,
  label: Schema.optionalKey(Schema.String),
  required: Schema.optionalKey(Schema.Boolean),
};

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

export const MediaKind = Schema.Literals(["image", "video", "audio", "document"]);
export type MediaKind = typeof MediaKind.Type;

export const FieldDefinition = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), ...base, maxLength: Schema.optionalKey(PositiveInt) }),
  Schema.Struct({ type: Schema.Literal("markdown"), ...base }),
  Schema.Struct({
    type: Schema.Literal("number"),
    ...base,
    integer: Schema.optionalKey(Schema.Boolean),
    min: Schema.optionalKey(Schema.Finite),
    max: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({ type: Schema.Literal("boolean"), ...base }),
  Schema.Struct({ type: Schema.Literal("date"), ...base }),
  Schema.Struct({ type: Schema.Literal("reference"), ...base, collection: Slug }),
  Schema.Struct({ type: Schema.Literal("slug"), ...base }),
  Schema.Struct({ type: Schema.Literal("media"), ...base, accept: Schema.optionalKey(MediaKind) }),
]).annotate({
  expected: "a field with type text, markdown, number, boolean, date, reference, slug or media",
});
export type FieldDefinition = typeof FieldDefinition.Type;

export const FieldDefinitions = Schema.Array(FieldDefinition).check(
  Schema.isMaxLength(100),
  Schema.makeFilter((fields: ReadonlyArray<FieldDefinition>) => {
    const names = fields.map((field) => field.name);
    return new Set(names).size === names.length || "Field names must be unique";
  }),
);

const IsoDate = Schema.String.check(
  Schema.makeFilter(
    (value: string) =>
      (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.test(value) &&
        !Number.isNaN(Date.parse(value))) ||
      "Expected an ISO 8601 date or date-time",
  ),
);

const valueSchema = (field: FieldDefinition): Schema.Codec<unknown> => {
  switch (field.type) {
    case "text":
      return field.maxLength === undefined ? Schema.String : Schema.String.check(Schema.isMaxLength(field.maxLength));
    case "markdown":
      return Schema.String;
    case "number":
      return Schema.Finite.check(
        Schema.makeFilter(
          (value: number) =>
            (field.integer !== true || Number.isInteger(value)) &&
            (field.min === undefined || value >= field.min) &&
            (field.max === undefined || value <= field.max),
          {
            message: `Expected a${field.integer ? "n integer" : " number"}${field.min === undefined ? "" : ` >= ${field.min}`}${field.max === undefined ? "" : ` <= ${field.max}`}`,
          },
        ),
      );
    case "boolean":
      return Schema.Boolean;
    case "date":
      return IsoDate;
    case "reference":
    case "media":
      return Schema.NonEmptyString;
    case "slug":
      return Slug;
  }
};

const NotBlank = Schema.String.check(
  Schema.makeFilter((value: string) => value.trim().length > 0 || "Required: enter a value"),
);

/** A required string field must hold more than whitespace. */
const requiredSchema = (field: FieldDefinition): Schema.Codec<unknown> =>
  field.type === "text" || field.type === "markdown" || field.type === "slug"
    ? NotBlank.pipe(Schema.decodeTo(valueSchema(field) as Schema.Codec<string>))
    : valueSchema(field);

/** Builds the schema an entry's `data` must satisfy for the given collection fields. */
export const entryDataSchema = (fields: ReadonlyArray<FieldDefinition>) =>
  Schema.Struct(
    Object.fromEntries(
      fields.map((field) => [
        field.name,
        field.required ? requiredSchema(field) : Schema.optionalKey(Schema.NullOr(valueSchema(field))),
      ]),
    ),
  );

/** The reference field values in validated entry data, keyed by the referenced collection slug. */
export const referencesIn = (fields: ReadonlyArray<FieldDefinition>, data: Record<string, unknown>) =>
  fields.flatMap((field) => {
    const value = data[field.name];
    return field.type === "reference" && typeof value === "string"
      ? [{ field: field.name, collection: field.collection, id: value }]
      : [];
  });

/** The media field values in validated entry data. */
export const mediaIn = (fields: ReadonlyArray<FieldDefinition>, data: Record<string, unknown>) =>
  fields.flatMap((field) => {
    const value = data[field.name];
    return field.type === "media" && typeof value === "string"
      ? [{ field: field.name, accept: field.accept, id: value }]
      : [];
  });
