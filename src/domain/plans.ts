/** Plans on the cloud instance, per workspace. Self-hosted instances have no plans and no limits beyond their own config. */
export type PlanId = "free" | "pro";
export type BillingInterval = "month" | "year";
export type Currency = "usd" | "eur" | "dkk";

export interface PlanLimits {
  /** Entries on main; null is unlimited. */
  readonly entries: number | null;
  /** Media bytes stored. */
  readonly storageBytes: number;
  readonly customDomains: number;
  /** Branches, change requests and preview tokens. History and restore are in every plan. */
  readonly branches: boolean;
  /** Public content API requests per calendar month (UTC); null is unlimited. */
  readonly requests: number | null;
  /** People in the workspace, owner included, counting pending invitations; null is unlimited. */
  readonly members: number | null;
  /** Bytes served from /media per calendar month (UTC); null is unlimited. */
  readonly mediaEgress: number | null;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

export const PLANS: Record<PlanId, PlanLimits> = {
  free: {
    entries: 1_000,
    storageBytes: 500 * MB,
    customDomains: 0,
    branches: false,
    requests: 5_000,
    mediaEgress: 5 * GB,
    members: 1,
  },
  pro: {
    entries: 25_000,
    storageBytes: 25 * GB,
    customDomains: 1,
    branches: true,
    requests: 500_000,
    mediaEgress: 250 * GB,
    members: 25,
  },
};

/** Pro's list prices in each currency's smallest unit, before tax (the Polar organization prices tax-exclusive). */
export const PRO_PRICES: Record<Currency, Record<BillingInterval, number>> = {
  usd: { month: 1000, year: 9000 },
  eur: { month: 1000, year: 9000 },
  dkk: { month: 7500, year: 67500 },
};

export const CURRENCIES: ReadonlyArray<Currency> = ["usd", "eur", "dkk"];

/** EU and EEA countries other than Denmark pay in euro. */
const EURO_COUNTRIES = new Set(
  "AT BE BG CY CZ DE EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK".split(" "),
);

/** Denmark pays in kroner, the rest of the EU/EEA in euro, everyone else in dollars. */
export const currencyForCountry = (country: string | null | undefined): Currency => {
  const code = country?.toUpperCase() ?? "";
  if (code === "DK") return "dkk";
  return EURO_COUNTRIES.has(code) ? "eur" : "usd";
};

export const isCurrency = (value: unknown): value is Currency => CURRENCIES.includes(value as Currency);

/** A price in the reader's locale: 75 kr., €10, $90. Whole amounts drop their decimals. */
export const formatPrice = (minor: number, currency: Currency, locale: string) => {
  const amount = minor / 100;
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  }).format(amount);
};
