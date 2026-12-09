import { type FormEvent, useEffect, useState } from "react";
import { useI18n } from "../i18n/context";
import { ApiError, api, type PreviewToken } from "../lib/api";
import { errorText, isPlanLimit } from "../lib/errors";
import { relativeTime } from "../lib/text";
import { UpgradePrompt } from "./plan";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";
import { Input } from "./ui/field";

/**
 * Settings → Public API: tokens that let a frontend read a branch with `?ref=<branch>`. A new token
 * is shown once, then only its name.
 */
export function PreviewTokens({
  base,
  copyLine,
  canManage,
}: {
  readonly base: string;
  readonly copyLine: (value: string) => React.ReactNode;
  /** Admins and owners create and revoke tokens; members see the list. */
  readonly canManage: boolean;
}) {
  const { t, locale } = useI18n();
  const [tokens, setTokens] = useState<ReadonlyArray<PreviewToken> | null>(null);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const [pending, setPending] = useState(false);
  const [revoking, setRevoking] = useState<PreviewToken | null>(null);

  useEffect(() => {
    api
      .previewTokens()
      .then(setTokens)
      .catch(() => setTokens([]));
  }, []);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      const token = await api.createPreviewToken(name.trim());
      setCreated(token.token);
      setTokens((previous) => [token, ...(previous ?? [])]);
      setName("");
    } catch (cause) {
      setError(cause instanceof ApiError ? errorText(cause, t) : t("preview.createFailed"));
      setLimited(isPlanLimit(cause));
    } finally {
      setPending(false);
    }
  };

  const revoke = async () => {
    if (!revoking) return;
    setPending(true);
    try {
      await api.revokePreviewToken(revoking.id);
      setTokens((previous) => previous?.filter((token) => token.id !== revoking.id) ?? null);
      setRevoking(null);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      {canManage ? (
        <form onSubmit={create} className="flex flex-wrap items-start gap-2">
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("preview.namePlaceholder")}
            aria-label={t("preview.name")}
            maxLength={100}
            className="min-w-0 flex-1 basis-60"
          />
          <Button type="submit" loading={pending && !revoking} disabled={!name.trim()}>
            {t("preview.create")}
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-danger">
          {error}
        </p>
      ) : null}
      {limited ? <UpgradePrompt /> : null}
      {created ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-warning">{t("preview.copyNow")}</p>
          {copyLine(created)}
        </div>
      ) : null}
      {tokens && tokens.length > 0 ? (
        <ul className="m-0 flex list-none flex-col rounded-card bg-ground p-0 shadow-[inset_0_0_0_1px_var(--line)]">
          {tokens.map((token) => (
            <li
              key={token.id}
              className="flex min-h-12 items-center gap-3 border-line border-t px-4 py-2 first:border-t-0"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{token.name}</span>
                <span className="truncate text-fg-subtle text-xs">
                  {token.lastUsedAt
                    ? t("preview.lastUsed", { when: relativeTime(token.lastUsedAt, locale) })
                    : t("preview.neverUsed")}
                </span>
              </span>
              {canManage ? (
                <Button size="sm" variant="danger-ghost" onClick={() => setRevoking(token)}>
                  {t("preview.revoke")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : tokens ? (
        <p className="m-0 text-fg-muted">{t("preview.none")}</p>
      ) : null}
      <p className="m-0 text-fg-muted">{t("preview.usage")}</p>
      {copyLine(`curl -H "Authorization: Bearer kpt_…" "${base}/entries?ref=my-branch"`)}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={t("preview.revokeTitle", { name: revoking?.name ?? "" })}
        description={t("preview.revokeBody")}
        confirmLabel={t("preview.revoke")}
        pending={pending}
        onConfirm={() => void revoke()}
      />
    </>
  );
}
