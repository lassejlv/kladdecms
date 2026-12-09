import { onlyLabels } from "../domain/media";
import { defaultLocale } from "../i18n/locales";
import type { MessageKey, Translate } from "../i18n/translate";
import { ApiError, type MediaKind, type PlanLimitKind } from "./api";

const byCode: Record<string, MessageKey> = {
  unauthorized: "errors.unauthorized",
  forbidden: "errors.forbidden",
  not_found: "errors.notFound",
  conflict: "errors.conflict",
  internal: "errors.internal",
  too_large: "errors.tooLarge",
  quota_exceeded: "errors.quotaExceeded",
  unsupported_type: "errors.unsupportedType",
  validation_failed: "errors.validation",
  email_not_verified: "errors.emailNotVerified",
  version_control_disabled: "errors.versionControlDisabled",
  plan_limit: "errors.planLimit",
  INVALID_EMAIL_OR_PASSWORD: "errors.invalidCredentials",
  INVALID_EMAIL: "errors.invalidEmail",
  INVALID_PASSWORD: "errors.invalidCredentials",
  USER_ALREADY_EXISTS: "errors.userExists",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "errors.userExists",
  PASSWORD_TOO_SHORT: "errors.passwordTooShort",
  PASSWORD_TOO_LONG: "errors.passwordTooLong",
  EMAIL_NOT_VERIFIED: "errors.emailNotVerified",
  INVALID_TOKEN: "errors.invalidToken",
  TOO_MANY_REQUESTS: "errors.tooManyRequests",
};

const planLimitKeys: Record<PlanLimitKind, MessageKey> = {
  entries: "billing.limit.entries",
  storage: "billing.limit.storage",
  custom_domains: "billing.limit.customDomains",
  branches: "billing.limit.branches",
  preview_tokens: "billing.limit.previewTokens",
  members: "billing.limit.members",
};

/** Whether an error is a plan limit, so the UI can offer an upgrade next to it. */
export const isPlanLimit = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code === "plan_limit";

/**
 * The message the UI shows for an error, in the active language. The API stays English, so English
 * shows its message as is; other languages map its error codes to translated messages, and anything
 * unknown falls back to a generic line.
 */
export const errorText = (error: unknown, t: Translate): string => {
  if (!(error instanceof ApiError)) return t("errors.network");
  if (t.locale === defaultLocale) return error.message;
  if (error.status === 429) return t("errors.tooManyRequests");
  if (error.status === 403 && /sign-up is restricted/i.test(error.message)) return t("errors.signUpRestricted");
  if (error.status === 403 && /sign-up is closed/i.test(error.message)) return t("errors.signUpClosed");
  if (error.code === "plan_limit" && error.limit) return t(planLimitKeys[error.limit]);
  const key = byCode[error.code] ?? byCode[error.code.toUpperCase()];
  if (key) return t(key);
  if (error.status === 403 && /verify your email/i.test(error.message)) return t("errors.emailNotVerified");
  return t("errors.generic");
};

/**
 * A field-level validation message in the active language. The API's messages are fixed English
 * sentences from its schemas, so each known shape maps to a translated message with its values.
 */
export const issueText = (message: string, t: Translate): string => {
  if (t.locale === defaultLocale) return message;
  if (/lowercase slug/i.test(message)) return t("validation.slug");
  if (/^Enter a hostname/i.test(message)) return t("domain.hostnameRequired");
  if (/isn't a valid hostname/i.test(message)) return t("domain.hostnameInvalid");
  if (/without a port or path/i.test(message)) return t("domain.hostnameOnly");
  if (/already has a custom domain/i.test(message)) return t("domain.onlyOne");
  const host = /^(?:Cloudflare rejected )?(\S+?)(?::| is reserved| is an apex domain| is already connected)/i.exec(
    message,
  );
  if (host?.[1] && /is reserved/i.test(message)) return t("domain.hostnameReserved", { hostname: host[1] });
  if (host?.[1] && /is an apex domain/i.test(message)) return t("domain.hostnameApex", { hostname: host[1] });
  if (host?.[1] && /is already connected/i.test(message)) return t("domain.hostnameTaken", { hostname: host[1] });
  if (host?.[1] && /^Cloudflare rejected/i.test(message)) return t("domain.cloudflareRejected", { hostname: host[1] });
  if (/field name of letters/i.test(message)) return t("validation.fieldName");
  if (/field names must be unique/i.test(message)) return t("validation.uniqueNames");
  if (/already exists in this collection/i.test(message)) return t("validation.slugTaken");
  if (/^collection ".*" already exists/i.test(message)) return t("validation.collectionExists");
  if (/ISO 8601/i.test(message)) return t("validation.date");
  if (/file is empty/i.test(message)) return t("media.emptyFile");
  if (/contents aren't|cut off|Content-Length/i.test(message)) return t("media.uploadBroken");
  if (/media library|id of a file/i.test(message)) return t("validation.media");
  const kind = /file of kind (image|video|audio|document)/i.exec(message)?.[1] as MediaKind | undefined;
  if (kind) return t(onlyLabels[kind]);
  if (/field with type/i.test(message)) return t("validation.fieldType");
  const reference = /id of an entry in collection "(.+)"/i.exec(message);
  if (reference?.[1]) return t("validation.reference", { collection: reference[1] });
  const number = /^Expected (?:an? )?(integer|number)(?: >= (-?[\d.]+))?(?: <= (-?[\d.]+))?$/i.exec(message);
  if (number) {
    const integer = number[1] === "integer";
    const min = number[2] === undefined ? undefined : Number(number[2]);
    const max = number[3] === undefined ? undefined : Number(number[3]);
    if (min !== undefined && max !== undefined) {
      return t(integer ? "validation.integerBetween" : "validation.numberBetween", { min, max });
    }
    if (min !== undefined) return t(integer ? "validation.integerMin" : "validation.numberMin", { min });
    if (max !== undefined) return t(integer ? "validation.integerMax" : "validation.numberMax", { max });
    return t(integer ? "validation.integer" : "validation.number");
  }
  const maxLength = /length of at most (\d+)/i.exec(message);
  if (maxLength?.[1]) return t("validation.maxLength", { count: Number(maxLength[1]) });
  const minLength = /length of at least (\d+)/i.exec(message);
  if (minLength?.[1]) return t("validation.minLength", { count: Number(minLength[1]) });
  if (/^required|^missing key/i.test(message)) return t("validation.required");
  return t("validation.invalid");
};

/** API issues by path, with each message translated. */
export const translatedIssues = (error: unknown, t: Translate): Record<string, string> => {
  if (!(error instanceof ApiError)) return {};
  return Object.fromEntries(error.issues.map((issue) => [issue.path, issueText(issue.message, t)]));
};
