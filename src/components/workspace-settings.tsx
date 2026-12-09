import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useI18n } from "../i18n/context";
import { ApiError, api, type WorkspaceSettings as Settings } from "../lib/api";
import { errorText } from "../lib/errors";
import { useSwitchBranch } from "./branches";
import { ProBadge, UpgradeLink, usePlan } from "./plan";
import { Switch } from "./ui/switch";

/**
 * Settings → Workspace: the version control switch. Owners only; turning it off waits until no
 * branch or change request is open, and those are listed with a way to each.
 */
export function WorkspaceSettings() {
  const { t } = useI18n();
  const router = useRouter();
  const switchTo = useSwitchBranch();
  const free = usePlan() === "free";
  const [settings, setSettings] = useState<Settings | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .workspaceSettings()
      .then(setSettings)
      .catch(() => setError(t("workspace.loadFailed")));
  }, [t]);

  const toggle = async (on: boolean) => {
    setPending(true);
    setError(null);
    try {
      setSettings(await api.setVersionControl(on));
      await router.invalidate({ sync: true });
    } catch (cause) {
      setError(cause instanceof ApiError ? errorText(cause, t) : t("workspace.saveFailed"));
    } finally {
      setPending(false);
    }
  };

  const blocked = settings !== null && (settings.openBranches.length > 0 || settings.openRequests.length > 0);
  const locked = !settings || pending || !settings.canManage || (settings.versionControl && blocked);
  return (
    <section className="flex flex-col gap-4">
      <h2 className="m-0 font-medium text-sm">{t("workspace.title")}</h2>
      <div className="rounded-card bg-ground p-4 shadow-[inset_0_0_0_1px_var(--line)]">
        <div className="flex items-start gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <label htmlFor="version-control" className="font-medium">
              {t("workspace.versionControl")}
            </label>
            <p id="version-control-help" className="m-0 text-fg-muted">
              {t("workspace.versionControlHelp")}
            </p>
            {free ? (
              <p className="m-0 mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-fg-muted">
                <ProBadge />
                <span>{t("billing.feature.versionControl")}</span>
                <UpgradeLink />
              </p>
            ) : null}
          </div>
          <Switch
            id="version-control"
            checked={settings?.versionControl ?? false}
            disabled={locked}
            onChange={(on) => void toggle(on)}
            aria-label={t("workspace.versionControl")}
            aria-describedby="version-control-help"
          />
        </div>
        {settings && !settings.canManage ? (
          <p className="m-0 mt-3 text-fg-subtle text-xs">{t("workspace.ownersOnly")}</p>
        ) : null}
        {settings?.versionControl && blocked ? (
          <div className="mt-4 flex flex-col gap-2 border-line border-t pt-4">
            <p className="m-0 text-warning">{t("workspace.openWork")}</p>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {settings.openRequests.map((request) => (
                <li key={`r${request.number}`} className="min-w-0 truncate">
                  <Link
                    to="/change-requests/$number"
                    params={{ number: String(request.number) }}
                    className="text-link no-underline hover:underline"
                  >
                    #{request.number} {request.title}
                  </Link>
                </li>
              ))}
              {settings.openBranches
                .filter((branch) => branch.request === null)
                .map((branch) => (
                  <li key={`b${branch.name}`} className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate font-mono text-xs">{branch.name}</span>
                    <button
                      type="button"
                      onClick={() => void switchTo(branch.name)}
                      className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-link hover:underline"
                    >
                      {t("workspace.switchToBranch")}
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="m-0 mt-3 text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
