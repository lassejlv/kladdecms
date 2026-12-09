import { Link } from "@tanstack/react-router";
import { useI18n } from "../i18n/context";
import { cn } from "../lib/cn";
import { isPlanLimit } from "../lib/errors";
import { Route as AppRoute } from "../routes/_app";
import { Badge } from "./ui/badge";

/** The active workspace's plan when billing applies to it: "free" | "pro", or null (self-hosted, exempt). */
export const usePlan = () => {
  const { session } = AppRoute.useLoaderData();
  return session.plan ?? null;
};

/** Marks a Pro-only control while the workspace is on Free. */
export function ProBadge({ className }: { readonly className?: string }) {
  const { t } = useI18n();
  return (
    <Badge tone="faint" className={className}>
      {t("billing.pro")}
    </Badge>
  );
}

/** The way to Pro for owners, or who to ask for everyone else. */
export function UpgradeLink({ className }: { readonly className?: string }) {
  const { t } = useI18n();
  const { session } = AppRoute.useLoaderData();
  const owner = session.workspaces.find((workspace) => workspace.id === session.activeWorkspaceId)?.role === "owner";
  return owner ? (
    <Link
      to="/settings"
      search={{ tab: "billing" }}
      className={cn("text-link no-underline hover:underline", className)}
    >
      {t("billing.upgradeLink")}
    </Link>
  ) : (
    <span className={className}>{t("billing.askOwner")}</span>
  );
}

/** Shown next to an action the plan refused: the reason, and the way to Pro for owners. */
export function UpgradePrompt({ error, message }: { readonly error?: unknown; readonly message?: string }) {
  if (error !== undefined && !isPlanLimit(error)) return null;
  return (
    <p role="status" className="m-0 text-fg-muted">
      {message ? <>{message} </> : null}
      <UpgradeLink />
    </p>
  );
}
