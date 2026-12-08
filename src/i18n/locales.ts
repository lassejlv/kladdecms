/** The admin's interface languages. English is the source; every other locale has every key. */
export const locales = ["en", "da", "sv", "nb", "de", "nl", "fr", "es"] as const;
export type Locale = (typeof locales)[number];

export const defaultLocale: Locale = "en";

/** Each language in its own name, for pickers. */
export const localeNames: Record<Locale, string> = {
  en: "English",
  da: "Dansk",
  sv: "Svenska",
  nb: "Norsk bokmål",
  de: "Deutsch",
  nl: "Nederlands",
  fr: "Français",
  es: "Español",
};

export const localeCookie = "kladde_lang";

export const isLocale = (value: unknown): value is Locale =>
  typeof value === "string" && (locales as ReadonlyArray<string>).includes(value);

/** Maps a BCP 47 tag to a supported locale: "da-DK" → da, "no"/"nn" → nb, "de-AT" → de. */
export const matchLocale = (tag: string): Locale | null => {
  const language = tag.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  if (language === "no" || language === "nn" || language === "nb") return "nb";
  return isLocale(language) ? language : null;
};

/** The best supported locale in an Accept-Language header, honouring q-values. */
export const matchAcceptLanguage = (header: string | null | undefined): Locale | null => {
  if (!header) return null;
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = params.map((param) => /^\s*q=([\d.]+)/.exec(param)?.[1]).find(Boolean);
      return { tag, q: q === undefined ? 1 : Number(q), index };
    })
    .filter((entry) => entry.tag && entry.tag !== "*" && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const entry of ranked) {
    const locale = matchLocale(entry.tag);
    if (locale) return locale;
  }
  return null;
};

const countryLocales: Record<string, Locale> = {
  DK: "da",
  GL: "da",
  FO: "da",
  SE: "sv",
  NO: "nb",
  DE: "de",
  AT: "de",
  CH: "de",
  LI: "de",
  NL: "nl",
  BE: "nl",
  FR: "fr",
  LU: "fr",
  MC: "fr",
  ES: "es",
  MX: "es",
  AR: "es",
  CO: "es",
  CL: "es",
  PE: "es",
};

export const localeForCountry = (country: string | null | undefined): Locale | null =>
  country ? (countryLocales[country.toUpperCase()] ?? null) : null;

export interface LocaleSignals {
  /** The signed-in user's saved choice; null means automatic. */
  readonly preference?: string | null | undefined;
  /** The language cookie, which signed-out pages also set. */
  readonly cookie?: string | null | undefined;
  readonly acceptLanguage?: string | null | undefined;
  /** Cloudflare's request.cf.country. */
  readonly country?: string | null | undefined;
}

/** Preference, then cookie, then Accept-Language, then country, then English. */
export const resolveLocale = ({ preference, cookie, acceptLanguage, country }: LocaleSignals): Locale =>
  (isLocale(preference) ? preference : null) ??
  (isLocale(cookie) ? cookie : null) ??
  matchAcceptLanguage(acceptLanguage) ??
  localeForCountry(country) ??
  defaultLocale;

/** Reads one cookie from a Cookie header. */
export const readCookie = (header: string | null | undefined, name: string) => {
  for (const part of (header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
};

/** The locale signals a request carries: the language cookie, Accept-Language and Cloudflare's country. */
export const requestSignals = (request: Request, { cookie = true } = {}): LocaleSignals => ({
  cookie: cookie ? readCookie(request.headers.get("cookie"), localeCookie) : null,
  acceptLanguage: request.headers.get("accept-language"),
  country: (request as Request & { cf?: { country?: unknown } }).cf?.country as string | undefined,
});
