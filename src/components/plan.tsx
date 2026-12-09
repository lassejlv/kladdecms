import { Link } from "@tanstack/react-router";
import { useI18n } from "../i18n/context";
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

/** Shown next to an action the plan refused: the reason, and the way to Pro for owners. */
export function UpgradePrompt({ error, message }: { readonly error?: unknown; readonly message?: string }) {
  const { t } = useI18n();
  const { session } = AppRoute.useLoaderData();
  if (error !== undefined && !isPlanLimit(error)) return null;
  const owner = session.workspaces.find((workspace) => workspace.id === session.activeWorkspaceId)?.role === "owner";
  return (
    <p role="status" className="m-0 text-fg-muted">
      {message ? <>{message} </> : null}
      {owner ? (
        <Link to="/settings" search={{ tab: "billing" }} className="text-link no-underline hover:underline">
          {t("billing.upgradeLink")}
        </Link>
      ) : (
        <span>{t("billing.askOwner")}</span>
      )}
    </p>
  );
}
