import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { RequestStatusBadge } from "../components/change-requests";
import { Empty, EmptyState } from "../components/empty";
import { PullRequestIcon } from "../components/icons";
import { BarTitle, PageBar } from "../components/page-bar";
import { ProBadge, UpgradeLink, usePlan } from "../components/plan";
import { Segmented, SegmentedLink } from "../components/ui/segmented";
import { useI18n } from "../i18n/context";
import { api, type ChangeRequestStatus, signedIn } from "../lib/api";
import { formatDateTime, timeAgo } from "../lib/text";

const statuses = ["open", "merged", "closed"] as const;

export const Route = createFileRoute("/_app/change-requests/")({
  validateSearch: (search: Record<string, unknown>): { status: ChangeRequestStatus } => ({
    status: statuses.includes(search.status as ChangeRequestStatus) ? (search.status as ChangeRequestStatus) : "open",
  }),
  loaderDeps: ({ search }) => ({ status: search.status }),
  loader: ({ deps }) =>
    signedIn(api.changeRequests(deps.status)).catch((error) => {
      if (error?.status === 404) throw notFound();
      throw error;
    }),
  component: ChangeRequestList,
});

function ChangeRequestList() {
  const requests = Route.useLoaderData();
  const { status } = Route.useSearch();
  const { t, locale } = useI18n();
  const free = usePlan() === "free";
  return (
    <>
      <PageBar>
        <BarTitle>
          <span className="inline-flex items-center gap-2">
            {t("nav.changeRequests")}
            {free ? <ProBadge /> : null}
          </span>
        </BarTitle>
      </PageBar>
      <div className="flex items-center gap-2 px-4 pt-4 pb-3">
        <Segmented label={t("request.filter")}>
          {statuses.map((value) => (
            <SegmentedLink key={value} to="/change-requests" search={{ status: value }} active={status === value}>
              {t(`request.status.${value}`)}
            </SegmentedLink>
          ))}
        </Segmented>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
          <ul className="m-0 list-none rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
            {requests.length === 0 ? (
              <li>
                {status === "open" ? (
                  <EmptyState icon={PullRequestIcon} title={t("request.emptyTitle")}>
                    {t("request.emptyBody")}
                    {free ? (
                      <span className="mt-2 block">
                        {t("billing.limit.branches")} <UpgradeLink />
                      </span>
                    ) : null}
                  </EmptyState>
                ) : (
                  <Empty>{t(status === "merged" ? "request.noneMerged" : "request.noneClosed")}</Empty>
                )}
              </li>
            ) : (
              requests.map((request) => (
                <li key={request.number} className="border-line border-t first:border-t-0">
                  <Link
                    to="/change-requests/$number"
                    params={{ number: String(request.number) }}
                    className="flex min-h-14 items-center gap-3 px-4 py-2.5 text-fg no-underline hover:bg-fill focus-visible:bg-fill"
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="min-w-0 truncate font-medium">
                        <span className="text-fg-subtle">#{request.number}</span> {request.title}
                      </span>
                      <span className="min-w-0 truncate text-fg-subtle text-xs">
                        <span className="font-mono">{request.branch}</span> · {request.author?.name ?? ""} ·{" "}
                        <time dateTime={request.updatedAt} title={formatDateTime(request.updatedAt, locale)}>
                          {timeAgo(request.updatedAt, locale)}
                        </time>
                      </span>
                    </span>
                    {request.approvals.length > 0 ? (
                      <span className="hidden shrink-0 text-fg-muted text-xs sm:inline">
                        {t("request.approvedBy", { count: request.approvals.length })}
                      </span>
                    ) : null}
                    <RequestStatusBadge status={request.status} />
                  </Link>
                </li>
              ))
            )}
          </ul>
        </div>
      </div>
    </>
  );
}
