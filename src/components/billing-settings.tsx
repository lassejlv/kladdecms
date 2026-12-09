import { useEffect, useState } from "react";
import { formatBytes } from "../domain/media";
import { formatPrice, PLANS } from "../domain/plans";
import { useI18n } from "../i18n/context";
import { ApiError, api, type Billing, type BillingInterval, type Currency } from "../lib/api";
import { cn } from "../lib/cn";
import { errorText } from "../lib/errors";
import { CheckIcon } from "./icons";
import { Button } from "./ui/button";
import { SegmentedChoice } from "./ui/segmented";
import { Select } from "./ui/select";

const currencies: ReadonlyArray<{ readonly value: Currency; readonly label: string }> = [
  { value: "usd", label: "USD" },
  { value: "eur", label: "EUR" },
  { value: "dkk", label: "DKK" },
];

/**
 * Settings → Plan & billing (owners): the plan and usage from our database, Upgrade → Polar checkout,
 * Manage billing → Polar's customer portal.
 */
export function BillingSettings({
  initial,
  justPaid,
}: {
  readonly initial: Billing | null;
  readonly justPaid: boolean;
}) {
  const { t, locale } = useI18n();
  const [billing, setBilling] = useState<Billing | null>(initial);
  const [failed, setFailed] = useState(false);
  const [interval, setInterval] = useState<BillingInterval>("month");
  const [currency, setCurrency] = useState<Currency | null>(null);
  const [pending, setPending] = useState<"checkout" | "portal" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Right after checkout the webhook can trail the redirect by a few seconds.
    const waiting = (current: Billing) => justPaid && current.plan === "free" && attempts++ < 10;
    const load = () =>
      api.billing().then(
        (next) => {
          setBilling(next);
          if (waiting(next)) timer = setTimeout(load, 3000);
        },
        () => setFailed(true),
      );
    if (!initial) void load();
    else if (waiting(initial)) timer = setTimeout(load, 3000);
    return () => clearTimeout(timer);
  }, [initial, justPaid]);

  if (failed) return <p className="m-0 text-fg-muted">{t("billing.loadFailed")}</p>;
  if (!billing) return <div className="h-40 rounded-card bg-fill" aria-busy="true" />;
  if (!billing.enabled) return <p className="m-0 text-fg-muted">{t("billing.unavailable")}</p>;

  const chosen = currency ?? billing.currency;
  const go = async (kind: "checkout" | "portal") => {
    setPending(kind);
    setError(null);
    try {
      const { url } = kind === "checkout" ? await api.billingCheckout(interval, chosen) : await api.billingPortal();
      window.location.assign(url);
    } catch (cause) {
      setError(cause instanceof ApiError ? errorText(cause, t) : t(`billing.${kind}Failed`));
      setPending(null);
    }
  };

  const date = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso));
  const sub = billing.subscription;
  const status =
    billing.exempt || !sub || billing.plan === "free"
      ? null
      : sub.status === "past_due"
        ? { tone: "text-warning", text: t("billing.pastDue") }
        : sub.cancelAtPeriodEnd && sub.currentPeriodEnd
          ? { tone: "text-fg-muted", text: t("billing.cancels", { date: date(sub.currentPeriodEnd) }) }
          : sub.currentPeriodEnd
            ? { tone: "text-fg-muted", text: t("billing.renews", { date: date(sub.currentPeriodEnd) }) }
            : null;
  const price = billing.prices[chosen][interval];
  const monthlyTotal = billing.prices[chosen].month * 12;
  const pro = PLANS.pro;
  const number = new Intl.NumberFormat(locale);

  return (
    <>
      {justPaid && billing.plan === "free" ? (
        <p role="status" className="m-0 rounded-card bg-fill px-4 py-3 text-fg-secondary">
          {t("billing.confirming")}
        </p>
      ) : null}
      <section className="flex flex-col gap-4">
        <h2 className="m-0 font-medium text-sm">{t("billing.currentPlan")}</h2>
        <div className="rounded-card bg-ground p-4 shadow-[inset_0_0_0_1px_var(--line)]">
          <div className="flex items-start gap-4 max-md:flex-col max-md:gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="font-medium text-base">
                {billing.exempt ? t("billing.noLimits") : billing.plan === "pro" ? t("billing.pro") : t("billing.free")}
                {sub?.interval && billing.plan === "pro" ? (
                  <span className="font-normal text-fg-muted">
                    {" · "}
                    {sub.interval === "year" ? t("billing.yearly") : t("billing.monthly")}
                  </span>
                ) : null}
              </span>
              {billing.exempt ? (
                <span className="text-fg-muted">{t("billing.exempt")}</span>
              ) : status ? (
                <span className={status.tone}>{status.text}</span>
              ) : billing.plan === "free" ? (
                <span className="text-fg-muted">{t("billing.freeIncludes")}</span>
              ) : null}
            </div>
            {billing.canManage && sub && !billing.exempt ? (
              <Button loading={pending === "portal"} onClick={() => void go("portal")} className="max-md:w-full">
                {t("billing.manage")}
              </Button>
            ) : null}
          </div>
          <div className="mt-4 flex flex-col gap-4 border-line border-t pt-4">
            <Meter
              label={t("billing.entries")}
              used={billing.usage.entries}
              limit={billing.limits.entries}
              format={(value) => number.format(value)}
            />
            <Meter
              label={t("billing.storage")}
              used={billing.usage.storageBytes}
              limit={billing.limits.storageBytes}
              format={(value) => formatBytes(value, locale)}
            />
            <Meter
              label={t("billing.mediaEgress")}
              used={billing.usage.mediaEgress}
              limit={billing.limits.mediaEgress}
              format={(value) => formatBytes(value, locale)}
            />
            <Meter
              label={t("billing.requests")}
              used={billing.usage.requests}
              limit={billing.limits.requests}
              format={(value) => number.format(value)}
            />
          </div>
        </div>
        {!billing.canManage ? <p className="m-0 text-fg-subtle text-xs">{t("billing.ownersOnly")}</p> : null}
      </section>

      {billing.plan === "free" && billing.billed && billing.canManage ? (
        <section className="flex flex-col gap-4">
          <h2 className="m-0 font-medium text-sm">{t("billing.upgradeTitle")}</h2>
          <div className="flex flex-col gap-5 rounded-card bg-ground p-4 shadow-[inset_0_0_0_1px_var(--line)]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentedChoice
                label={t("billing.interval")}
                value={interval}
                onChange={setInterval}
                options={[
                  { value: "month", label: t("billing.monthly") },
                  { value: "year", label: t("billing.yearly") },
                ]}
              />
              <Select
                aria-label={t("billing.currency")}
                value={chosen}
                onChange={setCurrency}
                options={currencies}
                className="w-24"
              />
            </div>
            <div className="flex flex-col gap-1">
              <p className="m-0 flex items-baseline gap-1.5">
                <span className="font-medium text-2xl tabular-nums">{formatPrice(price, chosen, locale)}</span>
                <span className="text-fg-muted">
                  {interval === "year" ? t("billing.perYear") : t("billing.perMonth")}
                </span>
              </p>
              <p className="m-0 text-fg-muted text-xs">
                {interval === "year"
                  ? t("billing.yearlySaving", { amount: formatPrice(monthlyTotal - price, chosen, locale) })
                  : t("billing.monthlyNote")}
              </p>
            </div>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {[
                t("billing.feature.entries", { count: number.format(pro.entries ?? 0) }),
                t("billing.feature.storage", { size: formatBytes(pro.storageBytes, locale) }),
                t("billing.feature.requests", { count: number.format(pro.requests ?? 0) }),
                t("billing.feature.mediaEgress", { size: formatBytes(pro.mediaEgress ?? 0, locale) }),
                t("billing.feature.members", { count: pro.members ?? 0 }),
                t("billing.feature.domain"),
                t("billing.feature.versionControl"),
              ].map((feature) => (
                <li key={feature} className="flex items-start gap-2">
                  <CheckIcon className="mt-0.5 size-4 shrink-0 text-fg-icon" aria-hidden />
                  <span>{feature}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-col gap-2">
              <Button
                variant="primary"
                loading={pending === "checkout"}
                onClick={() => void go("checkout")}
                className="self-start max-md:w-full"
              >
                {t("billing.upgrade")}
              </Button>
              <p className="m-0 text-fg-subtle text-xs">{t("billing.vatNote")}</p>
            </div>
          </div>
        </section>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-danger">
          {error}
        </p>
      ) : null}
    </>
  );
}

function Meter({
  label,
  used,
  limit,
  format,
}: {
  readonly label: string;
  readonly used: number;
  readonly limit: number | null;
  readonly format: (value: number) => string;
}) {
  const { t } = useI18n();
  const share = limit ? Math.min(1, used / limit) : 0;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{label}</span>
        <span className="text-fg-muted tabular-nums">
          {limit === null
            ? t("billing.usedUnlimited", { used: format(used) })
            : t("billing.usageOf", { used: format(used), limit: format(limit) })}
        </span>
      </div>
      {limit === null ? null : (
        <div className="h-1.5 overflow-hidden rounded-full bg-fill-strong" aria-hidden="true">
          <div
            className={cn(
              "h-full rounded-full",
              share >= 1 ? "bg-danger" : share >= 0.9 ? "bg-warning" : "bg-fg-secondary",
            )}
            style={{ width: `${Math.max(share * 100, used > 0 ? 1 : 0)}%` }}
          />
        </div>
      )}
    </div>
  );
}
