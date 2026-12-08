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

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const short = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const long = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });

/** "4 min ago", "Yesterday", "Dec 3", "Dec 3, 2025". */
export const timeAgo = (iso: string, now = Date.now()) => {
  const date = new Date(iso);
  const seconds = Math.round((date.getTime() - now) / 1000);
  if (Math.abs(seconds) < 45) return "Just now";
  if (Math.abs(seconds) < 3600) return relative.format(Math.round(seconds / 60), "minute");
  if (Math.abs(seconds) < 86_400) return relative.format(Math.round(seconds / 3600), "hour");
  if (Math.abs(seconds) < 172_800) return "Yesterday";
  return date.getFullYear() === new Date(now).getFullYear() ? short.format(date) : long.format(date);
};

export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
