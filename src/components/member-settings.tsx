import { useRouter } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { atLeast } from "../domain/roles";
import { useI18n } from "../i18n/context";
import type { MessageKey } from "../i18n/translate";
import { api, type Invitation, type Member, type MemberList, type Role } from "../lib/api";
import { errorText, isPlanLimit } from "../lib/errors";
import { Route as AppRoute } from "../routes/_app";
import { UpgradePrompt } from "./plan";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";
import { Input } from "./ui/field";
import { Select } from "./ui/select";

const roleKeys: Record<Role, MessageKey> = {
  owner: "members.role.owner",
  admin: "members.role.admin",
  member: "members.role.member",
};

const listClass = "m-0 flex list-none flex-col rounded-card bg-ground p-0 shadow-[inset_0_0_0_1px_var(--line)]";
const rowClass =
  "flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-line border-t px-4 py-2.5 first:border-t-0";
const actionsClass = "ml-auto flex shrink-0 items-center gap-1";
const roleTextClass = "w-36 px-3 text-fg-muted";
/** Every row keeps its action slot, so roles line up whether or not a row has an action. */
const actionSlotClass = "flex min-w-20 justify-end";

type Pending =
  | { readonly kind: "remove"; readonly member: Member }
  | { readonly kind: "revoke"; readonly invitation: Invitation }
  | { readonly kind: "leave" };

/**
 * Settings → Members: who's in the workspace and pending invitations. Admins and owners invite,
 * change roles and remove; only owners touch owners; everyone can leave except the last owner.
 */
export function MemberSettings() {
  const { t, locale } = useI18n();
  const router = useRouter();
  const { session } = AppRoute.useLoaderData();
  const [list, setList] = useState<MemberList | null>(null);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [inviting, setInviting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<{ readonly text: string; readonly limited: boolean } | null>(null);
  const [confirm, setConfirm] = useState<Pending | null>(null);
  const [working, setWorking] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const load = () =>
    api
      .members()
      .then(setList)
      .catch(() => setError({ text: t("members.loadFailed"), limited: false }));

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once per workspace
  useEffect(() => {
    void load();
  }, [session.activeWorkspaceId]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const fail = (cause: unknown) => setError({ text: errorText(cause, t), limited: isPlanLimit(cause) });

  const invite = async (event: FormEvent) => {
    event.preventDefault();
    setInviting(true);
    setError(null);
    setNotice(null);
    try {
      const sent = await api.inviteMember(email.trim(), role);
      setNotice(sent.emailSent ? t("members.sent", { email: sent.email }) : t("members.notSent"));
      setEmail("");
      await load();
    } catch (cause) {
      fail(cause);
    } finally {
      setInviting(false);
    }
  };

  const changeRole = async (member: Member, next: Role) => {
    setError(null);
    setNotice(null);
    try {
      await api.changeMemberRole(member.id, next);
      await load();
      if (member.userId === session.user.id) await router.invalidate({ sync: true });
    } catch (cause) {
      fail(cause);
    }
  };

  const run = async () => {
    if (!confirm) return;
    setWorking(true);
    setError(null);
    setNotice(null);
    try {
      if (confirm.kind === "remove") await api.removeMember(confirm.member.id);
      if (confirm.kind === "revoke") await api.revokeInvitation(confirm.invitation.id);
      if (confirm.kind === "leave") {
        await api.leaveWorkspace();
        setConfirm(null);
        await router.invalidate({ sync: true });
        await router.navigate({ to: "/" });
        return;
      }
      setConfirm(null);
      await load();
    } catch (cause) {
      setConfirm(null);
      fail(cause);
    } finally {
      setWorking(false);
    }
  };

  const me = list?.role ?? "member";
  const canManage = atLeast(me, "admin");
  const owners = list?.members.filter((member) => member.role === "owner").length ?? 0;
  const full = list !== null && list.limit !== null && list.used >= list.limit;
  const free = full && list?.limit === 1;
  const dateFormat = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
  const roleOptions = (["owner", "admin", "member"] as const)
    .filter((value) => value !== "owner" || me === "owner")
    .map((value) => ({ value, label: t(roleKeys[value]) }));

  return (
    <>
      <section className="flex flex-col gap-4">
        <div>
          <h2 className="m-0 font-medium text-sm">{t("members.title")}</h2>
          <p className="m-0 mt-1 text-fg-muted">
            {list && list.limit !== null && list.limit > 1
              ? t("members.seats", { used: list.used, limit: list.limit })
              : t("members.lede")}
          </p>
        </div>
        {canManage ? (
          <form onSubmit={invite} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-start gap-2">
              <Input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={t("members.emailPlaceholder")}
                aria-label={t("members.email")}
                autoComplete="off"
                disabled={full}
                className="min-w-0 flex-1 basis-60 max-md:basis-full"
              />
              <Select
                value={role}
                onChange={setRole}
                options={roleOptions.filter((option) => option.value !== "owner")}
                aria-label={t("members.roleLabel")}
                className="w-32 max-md:flex-1"
              />
              <Button type="submit" loading={inviting} disabled={full || !email.trim()}>
                {t("members.invite")}
              </Button>
            </div>
            <p className="m-0 text-fg-subtle text-xs">{t("members.rolesHelp")}</p>
          </form>
        ) : null}
        {full && canManage ? (
          free ? (
            <UpgradePrompt message={t("members.freeLimit")} />
          ) : (
            <p role="status" className="m-0 text-fg-muted">
              {t("members.full", { limit: list?.limit ?? 0 })}
            </p>
          )
        ) : null}
        {notice ? (
          <p role="status" className="m-0 text-fg-muted">
            {notice}
          </p>
        ) : null}
        {error ? (
          <>
            <p role="alert" className="m-0 text-danger">
              {error.text}
            </p>
            {error.limited ? <UpgradePrompt /> : null}
          </>
        ) : null}
        {list ? (
          <ul className={listClass} aria-label={t("members.title")}>
            {list.members.map((member) => {
              const self = member.userId === session.user.id;
              const authority = canManage && (me === "owner" || member.role !== "owner");
              const soleOwner = member.role === "owner" && owners <= 1;
              return (
                <li key={member.id} className={rowClass}>
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-fill-strong font-medium text-fg text-xs">
                    {(member.name || member.email).slice(0, 1).toUpperCase()}
                  </span>
                  <span className="flex min-w-0 flex-1 basis-40 flex-col">
                    <span className="truncate">
                      {member.name || member.email}
                      {self ? <span className="text-fg-subtle"> {t("members.you")}</span> : null}
                    </span>
                    <span className="truncate text-fg-subtle text-xs">{member.email}</span>
                  </span>
                  <span className={actionsClass}>
                    {authority && !soleOwner ? (
                      <Select
                        size="sm"
                        value={member.role}
                        onChange={(next) => void changeRole(member, next)}
                        options={roleOptions}
                        aria-label={t("members.roleFor", { name: member.name || member.email })}
                        className="w-36"
                      />
                    ) : (
                      <span className={roleTextClass}>{t(roleKeys[member.role])}</span>
                    )}
                    <span className={actionSlotClass}>
                      {self ? (
                        soleOwner ? null : (
                          <Button size="sm" variant="danger-ghost" onClick={() => setConfirm({ kind: "leave" })}>
                            {t("members.leave")}
                          </Button>
                        )
                      ) : authority ? (
                        <Button size="sm" variant="danger-ghost" onClick={() => setConfirm({ kind: "remove", member })}>
                          {t("members.remove")}
                        </Button>
                      ) : null}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>
      {list && list.invitations.length > 0 ? (
        <section className="flex flex-col gap-4">
          <h2 className="m-0 font-medium text-sm">{t("members.pending")}</h2>
          <ul className={listClass} aria-label={t("members.pending")}>
            {list.invitations.map((invitation) => (
              <li key={invitation.id} className={rowClass}>
                <span className="flex min-w-0 flex-1 basis-40 flex-col">
                  <span className="truncate">{invitation.email}</span>
                  <span className="truncate text-fg-subtle text-xs">
                    {invitation.invitedBy
                      ? t("members.invitedBy", {
                          name: invitation.invitedBy,
                          date: dateFormat.format(new Date(invitation.expiresAt)),
                        })
                      : t("members.expires", { date: dateFormat.format(new Date(invitation.expiresAt)) })}
                  </span>
                </span>
                <span className={actionsClass}>
                  <span className={roleTextClass}>{t(roleKeys[invitation.role])}</span>
                  <button
                    type="button"
                    onClick={() => navigator.clipboard.writeText(invitation.url).then(() => setCopied(invitation.id))}
                    className="h-7 shrink-0 cursor-pointer border-0 bg-transparent px-2.5 text-fg-muted text-compact hover:text-fg focus-visible:underline"
                  >
                    {copied === invitation.id ? t("editor.copied") : t("members.copyLink")}
                  </button>
                  <span className={actionSlotClass}>
                    <Button size="sm" variant="danger-ghost" onClick={() => setConfirm({ kind: "revoke", invitation })}>
                      {t("members.revoke")}
                    </Button>
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => (open ? undefined : setConfirm(null))}
        title={
          confirm?.kind === "remove"
            ? t("members.removeTitle", { name: confirm.member.name || confirm.member.email })
            : confirm?.kind === "revoke"
              ? t("members.revokeTitle", { email: confirm.invitation.email })
              : t("members.leaveTitle")
        }
        description={
          confirm?.kind === "remove"
            ? t("members.removeBody")
            : confirm?.kind === "revoke"
              ? t("members.revokeBody")
              : t("members.leaveBody")
        }
        confirmLabel={
          confirm?.kind === "remove"
            ? t("members.remove")
            : confirm?.kind === "revoke"
              ? t("members.revoke")
              : t("members.leave")
        }
        pending={working}
        onConfirm={() => void run()}
      />
    </>
  );
}
