import { useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { formatBytes } from "../domain/media";
import { useI18n } from "../i18n/context";
import { ApiError, api, type DeletionPlan, type WorkspaceLine } from "../lib/api";
import { errorText } from "../lib/errors";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";
import { Field, Input } from "./ui/field";

/**
 * Settings → Account → Delete account (cloud only). The dialog lists what goes, what the account just
 * leaves, and what blocks it (sole ownership of a workspace others are in), then asks for the typed
 * email and the password.
 */
export function DeleteAccount({ email }: { readonly email: string }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<DeletionPlan | null>(null);
  const [typed, setTyped] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ readonly field?: "email" | "password"; readonly text: string } | null>(null);

  const start = async () => {
    setOpen(true);
    setPlan(null);
    setError(null);
    setTyped("");
    setPassword("");
    try {
      setPlan(await api.deletionPlan());
    } catch (cause) {
      setError({ text: errorText(cause, t) });
    }
  };

  const openMembers = async (workspace: WorkspaceLine) => {
    await api.setActiveWorkspace(workspace.id);
    setOpen(false);
    await router.invalidate({ sync: true });
    await router.navigate({ to: "/settings", search: { tab: "members" } });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api.deleteAccount(typed.trim(), password);
      await router.navigate({ to: "/account-deleted" });
    } catch (cause) {
      const field =
        cause instanceof ApiError ? (cause.issues[0]?.path === "body.password" ? "password" : undefined) : undefined;
      setError({ field, text: field === "password" ? t("deletion.wrongPassword") : errorText(cause, t) });
      setPending(false);
    }
  };

  const blocked = (plan?.blockers.length ?? 0) > 0;
  const matches = typed.trim().toLowerCase() === email.toLowerCase();

  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="m-0 font-medium text-sm">{t("deletion.title")}</h2>
        <p className="m-0 mt-1 text-fg-muted">{t("deletion.lede")}</p>
      </div>
      <div>
        <Button variant="danger" onClick={() => void start()}>
          {t("deletion.open")}
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={(next) => (pending ? undefined : setOpen(next))}
        title={t("deletion.dialogTitle")}
        width="w-[480px]"
        footer={
          <>
            <Button variant="ghost-muted" onClick={() => setOpen(false)} disabled={pending}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              type="submit"
              form="delete-account"
              loading={pending}
              disabled={!plan || blocked || !matches || !password}
            >
              {t("deletion.confirm")}
            </Button>
          </>
        }
      >
        {!plan ? (
          error ? (
            <p role="alert" className="m-0 text-danger">
              {error.text}
            </p>
          ) : (
            <p className="m-0 text-fg-muted">{t("deletion.loading")}</p>
          )
        ) : (
          <form id="delete-account" onSubmit={submit} className="flex max-h-[60dvh] flex-col gap-5 overflow-y-auto">
            {plan.blockers.length > 0 ? (
              <Group text={t("deletion.blocked")} tone="text-warning">
                {plan.blockers.map((workspace) => (
                  <Row key={workspace.id} name={workspace.name}>
                    <Button size="sm" variant="ghost" onClick={() => void openMembers(workspace)}>
                      {t("deletion.manageMembers")}
                    </Button>
                  </Row>
                ))}
              </Group>
            ) : null}
            {plan.deletes.length > 0 ? (
              <Group text={t("deletion.deletes")}>
                {plan.deletes.map((workspace) => (
                  <Row
                    key={workspace.id}
                    name={workspace.name}
                    meta={t("deletion.size", {
                      count: workspace.entries,
                      size: formatBytes(workspace.mediaBytes, locale),
                    })}
                  />
                ))}
              </Group>
            ) : null}
            {plan.leaves.length > 0 ? (
              <Group text={t("deletion.leaves")}>
                {plan.leaves.map((workspace) => (
                  <Row key={workspace.id} name={workspace.name} />
                ))}
              </Group>
            ) : null}
            <p className="m-0 text-fg-muted">{t("deletion.alsoGone")}</p>
            {blocked ? null : (
              <>
                <Field
                  label={t("deletion.typeEmail", { email })}
                  htmlFor="delete-email"
                  error={error?.field === "email" ? error.text : undefined}
                >
                  <Input
                    id="delete-email"
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Field>
                <Field
                  label={t("deletion.password")}
                  htmlFor="delete-password"
                  error={error?.field === "password" ? error.text : undefined}
                >
                  <Input
                    id="delete-password"
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                  />
                </Field>
                {error && !error.field ? (
                  <p role="alert" className="m-0 text-danger">
                    {error.text}
                  </p>
                ) : null}
              </>
            )}
          </form>
        )}
      </Dialog>
    </section>
  );
}

function Group({
  text,
  tone = "text-fg-secondary",
  children,
}: {
  readonly text: string;
  readonly tone?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <p className={`m-0 ${tone}`}>{text}</p>
      <ul className="m-0 flex list-none flex-col rounded-card bg-ground p-0 shadow-[inset_0_0_0_1px_var(--line)]">
        {children}
      </ul>
    </div>
  );
}

function Row({
  name,
  meta,
  children,
}: {
  readonly name: string;
  readonly meta?: string;
  readonly children?: React.ReactNode;
}) {
  return (
    <li className="flex min-h-11 items-center gap-3 border-line border-t px-3.5 py-2 first:border-t-0">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{name}</span>
        {meta ? <span className="truncate text-fg-subtle text-xs">{meta}</span> : null}
      </span>
      {children}
    </li>
  );
}
