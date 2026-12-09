/** Pro's prices per workspace, in each currency's smallest unit. Keep in step with src/domain/plans.ts in the app. */
export const PRO_PRICES = {
  usd: { month: 1000, year: 9000 },
  eur: { month: 1000, year: 9000 },
  dkk: { month: 7500, year: 67500 },
} as const;

export type Currency = keyof typeof PRO_PRICES;
