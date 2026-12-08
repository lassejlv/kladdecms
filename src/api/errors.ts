import { Schema, SchemaIssue } from "effect";
import { currentRequest } from "../services/request-context";

export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  message: Schema.String,
}) {}

export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", {
  message: Schema.String,
}) {}

export class Unauthorized extends Schema.TaggedError<Unauthorized>()("Unauthorized", {
  message: Schema.String,
}) {}

export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {
  message: Schema.String,
}) {}

export class EmailNotVerified extends Schema.TaggedError<EmailNotVerified>()("EmailNotVerified", {
  message: Schema.String,
}) {}

export class TooLarge extends Schema.TaggedError<TooLarge>()("TooLarge", {
  message: Schema.String,
}) {}

export class QuotaExceeded extends Schema.TaggedError<QuotaExceeded>()("QuotaExceeded", {
  message: Schema.String,
}) {}

export class UnsupportedType extends Schema.TaggedError<UnsupportedType>()("UnsupportedType", {
  message: Schema.String,
}) {}

const Issue = Schema.Struct({ path: Schema.String, message: Schema.String });

export class ValidationFailed extends Schema.TaggedError<ValidationFailed>()("ValidationFailed", {
  message: Schema.String,
  issues: Schema.Array(Issue),
}) {}

export type ApiError =
  | NotFound
  | Conflict
  | Unauthorized
  | Forbidden
  | EmailNotVerified
  | ValidationFailed
  | TooLarge
  | QuotaExceeded
  | UnsupportedType;

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

/** Converts a schema decoding failure into a ValidationFailed with one issue per invalid path. */
export const validationFailed =
  (target: string) =>
  (error: Schema.SchemaError): ValidationFailed =>
    new ValidationFailed({
      message: `Invalid ${target}`,
      issues: formatIssues(error.issue).issues.map((issue) => ({
        path: [
          target,
          ...(issue.path ?? []).map((segment) => String(typeof segment === "object" ? segment.key : segment)),
        ].join("."),
        message: issue.message,
      })),
    });

const errorCodes = {
  NotFound: [404, "not_found"],
  Conflict: [409, "conflict"],
  Unauthorized: [401, "unauthorized"],
  Forbidden: [403, "forbidden"],
  EmailNotVerified: [403, "email_not_verified"],
  ValidationFailed: [400, "validation_failed"],
  TooLarge: [413, "too_large"],
  QuotaExceeded: [413, "quota_exceeded"],
  UnsupportedType: [415, "unsupported_type"],
} as const satisfies Record<ApiError["_tag"], readonly [number, string]>;

export interface ErrorBody {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly issues?: ReadonlyArray<{ readonly path: string; readonly message: string }>;
    /** The X-Kladde-RequestId of the response, for support questions. */
    readonly requestId?: string;
  };
}

/** The single place where typed API errors become HTTP status codes and the JSON error shape. */
export const toErrorResponse = (error: ApiError, requestId = currentRequest()?.id) => {
  const [status, code] = errorCodes[error._tag];
  const body: ErrorBody = {
    error: {
      code,
      message: error.message,
      ...(error._tag === "ValidationFailed" ? { issues: error.issues } : {}),
      ...(requestId ? { requestId } : {}),
    },
  };
  return { status, body };
};

export const internalErrorBody = (requestId = currentRequest()?.id): ErrorBody => ({
  error: { code: "internal", message: "Internal server error", ...(requestId ? { requestId } : {}) },
});
