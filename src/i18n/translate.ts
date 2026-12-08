import type { Locale } from "./locales";
import type { en } from "./messages/en";

export type Plural = { readonly one: string; readonly other: string; readonly many?: string; readonly zero?: string };

/** Every locale's dictionary must have every key of the English source; a missing key fails typecheck. */
export type Dictionary = { readonly [K in keyof typeof en]: (typeof en)[K] extends string ? string : Plural };
export type MessageKey = keyof typeof en;
export type Params = Readonly<Record<string, string | number>>;

/**
 * Builds t(key, params). Placeholders are {name}; numbers are formatted in the locale. A plural
 * message picks its form with Intl.PluralRules from params.count. Whole sentences only: never
 * concatenate translated fragments.
 */
export const createTranslator = (locale: Locale, messages: Dictionary) => {
  const plural = new Intl.PluralRules(locale);
  const number = new Intl.NumberFormat(locale);
  const translate = (key: MessageKey, params: Params = {}): string => {
    const message = messages[key] as string | Plural;
    const template =
      typeof message === "string"
        ? message
        : (message[plural.select(Number(params.count ?? 0)) as keyof Plural] ?? message.other);
    return template.replace(/\{(\w+)\}/g, (match, name: string) => {
      const value = params[name];
      if (value === undefined) return match;
      return typeof value === "number" ? number.format(value) : value;
    });
  };
  return Object.assign(translate, { locale });
};

export type Translate = ReturnType<typeof createTranslator>;

const loaders: Record<Locale, () => Promise<Dictionary>> = {
  en: () => import("./messages/en").then((module) => module.en),
  da: () => import("./messages/da").then((module) => module.da),
  sv: () => import("./messages/sv").then((module) => module.sv),
  nb: () => import("./messages/nb").then((module) => module.nb),
  de: () => import("./messages/de").then((module) => module.de),
  nl: () => import("./messages/nl").then((module) => module.nl),
  fr: () => import("./messages/fr").then((module) => module.fr),
  es: () => import("./messages/es").then((module) => module.es),
};

/** Loads one locale's dictionary; each is its own chunk, so the browser only downloads the one in use. */
export const loadMessages = (locale: Locale) => loaders[locale]();
