/**
 * Plans and prices come from the app's single source, src/domain/plans.ts, so the landing page and the
 * admin can't disagree.
 */
import { PLANS, type PlanLimits, PRO_PRICES } from "../../../src/domain/plans";

export { type Currency, PLANS, PRO_PRICES } from "../../../src/domain/plans";

const MB = 1024 * 1024;
const GB = 1024 * MB;
const number = new Intl.NumberFormat("en-US");

/** "1,000" or "Unlimited". */
export const count = (value: number | null) => (value === null ? "Unlimited" : number.format(value));

/** "500 MB", "25 GB". */
export const size = (bytes: number) =>
  bytes >= GB ? `${number.format(bytes / GB)} GB` : `${number.format(bytes / MB)} MB`;

/** A price per currency in minor units, as the pricing script reads it from `data-price`. */
export type Prices = Record<keyof typeof PRO_PRICES, number>;
const free: Prices = { usd: 0, eur: 0, dkk: 0 };
const pro = (interval: "month" | "year"): Prices => ({
  usd: PRO_PRICES.usd[interval],
  eur: PRO_PRICES.eur[interval],
  dkk: PRO_PRICES.dkk[interval],
});

const features = (limits: PlanLimits) => [
  `${count(limits.entries)} entries`,
  `${size(limits.storageBytes)} media storage`,
  `${count(limits.requests)} API requests / month`,
  ...(limits.mediaEgress === null ? [] : [`${size(limits.mediaEgress)} media bandwidth / month`]),
  ...(limits.members !== null && limits.members > 1 ? [`Up to ${number.format(limits.members)} team members`] : []),
  ...(limits.customDomains === 0
    ? ["MCP, history and restore"]
    : [
        limits.customDomains === 1
          ? "A custom domain for the content API"
          : `${limits.customDomains} custom domains for the content API`,
      ]),
  ...(limits.branches ? ["Branches, change requests and preview tokens"] : []),
];

/** The two plans as the landing section and /pricing show them, built from the app's own limits and prices. */
export const plans = [
  {
    id: "free" as const,
    name: "Free",
    lede: "For trying kladde and small sites.",
    month: free,
    year: free,
    features: features(PLANS.free),
  },
  {
    id: "pro" as const,
    name: "Pro",
    lede: "For production sites with a review workflow.",
    month: pro("month"),
    year: pro("year"),
    features: features(PLANS.pro),
  },
];
