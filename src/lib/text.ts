/** Turns a label or title into a URL slug: lowercase ASCII words joined by dashes. */
export const slugify = (value: string) =>
  value
    .toLowerCase()
    .replaceAll("æ", "ae")
    .replaceAll("ø", "oe")
    .replaceAll("å", "aa")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 128);

/** Turns a label into a field name the API accepts: a letter, then letters, digits and underscores. */
export const fieldNameOf = (label: string) => {
  const words = slugify(label).split("-").filter(Boolean);
  const name = words.map((word, index) => (index === 0 ? word : word[0]?.toUpperCase() + word.slice(1))).join("");
  return /^[a-z]/.test(name) ? name.slice(0, 64) : `field${name}`.slice(0, 64);
};

const formatters = new Map<string, ReturnType<typeof makeFormatters>>();

const makeFormatters = (locale: string) => ({
  relative: new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
  short: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
  long: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" }),
  dateTime: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }),
});

const formattersFor = (locale: string) => {
  let found = formatters.get(locale);
  if (!found) {
    found = makeFormatters(locale);
    formatters.set(locale, found);
  }
  return found;
};

/** "now", "4 minutes ago", "yesterday", "3 Dec", "3 Dec 2025", in the given locale, for use mid-sentence. */
export const relativeTime = (iso: string, locale: string, now = Date.now()) => {
  const { relative, short, long } = formattersFor(locale);
  const date = new Date(iso);
  const seconds = Math.round((date.getTime() - now) / 1000);
  if (Math.abs(seconds) < 45) return relative.format(0, "second");
  if (Math.abs(seconds) < 3600) return relative.format(Math.round(seconds / 60), "minute");
  if (Math.abs(seconds) < 86_400) return relative.format(Math.round(seconds / 3600), "hour");
  if (Math.abs(seconds) < 172_800) return relative.format(-1, "day");
  return date.getFullYear() === new Date(now).getFullYear() ? short.format(date) : long.format(date);
};

/** relativeTime with a capital first letter, for a value standing on its own: "Now", "Yesterday". */
export const timeAgo = (iso: string, locale: string, now = Date.now()) => {
  const text = relativeTime(iso, locale, now);
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
};

/** Date and time, e.g. "8 Dec 2026, 14:17", in the given locale. */
export const formatDateTime = (iso: string, locale: string) => formattersFor(locale).dateTime.format(new Date(iso));

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
