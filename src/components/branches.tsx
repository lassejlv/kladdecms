import { Link, useRouter } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useI18n } from "../i18n/context";
import { ApiError, api, type Branch, type BranchSummary } from "../lib/api";
import { cn } from "../lib/cn";
import { errorText, isPlanLimit } from "../lib/errors";
import { OpenRequestDialog } from "./change-requests";
import { BranchIcon, CheckIcon, ChevronUpDownIcon, PlusIcon, PullRequestIcon, TrashIcon } from "./icons";
import { ProBadge, UpgradePrompt, usePlan } from "./plan";
import { Button, buttonClass } from "./ui/button";
import { ConfirmDialog, Dialog } from "./ui/dialog";
import { Field, Input } from "./ui/field";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "./ui/menu";

/** Switches the admin to a branch (null is main) and reloads everything through it. */
export function useSwitchBranch() {
  const router = useRouter();
  return async (name: string | null) => {
    await api.switchBranch(name);
    await router.invalidate({ sync: true });
  };
}

/** The sidebar's branch picker, under the workspace: main or a branch, new branch, delete branch. */
export function BranchSwitcher({
  branches,
  current,
}: {
  readonly branches: ReadonlyArray<BranchSummary>;
  readonly current: Branch | null;
}) {
  const { t } = useI18n();
  const switchTo = useSwitchBranch();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const changes = branches.find((branch) => branch.id === current?.id)?.changes ?? 0;
  const free = usePlan() === "free";

  return (
    <>
      <Menu
        align="start"
        width="w-60"
        trigger={
          <button
            type="button"
            aria-label={t("branch.switcher")}
            className={cn(
              "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-item max-md:h-11 bg-transparent px-2 text-left text-fg-secondary hover:bg-fill hover:text-fg focus-visible:ring-3 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0",
              current && "bg-fill-selected text-fg hover:bg-fill-selected",
            )}
          >
            <BranchIcon className={current ? "text-info" : "text-fg-icon"} />
            <span className="min-w-0 flex-1 truncate">{current?.name ?? "main"}</span>
            <ChevronUpDownIcon className="text-fg-icon" />
          </button>
        }
      >
        <MenuLabel>{t("branch.branches")}</MenuLabel>
        <MenuItem onClick={() => void switchTo(null)}>
          <span className="min-w-0 flex-1 truncate">main</span>
          {current ? null : <CheckIcon />}
        </MenuItem>
        {branches.map((branch) => (
          <MenuItem key={branch.id} onClick={() => void switchTo(branch.name)}>
            <span className="min-w-0 flex-1 truncate">{branch.name}</span>
            <span className="shrink-0 text-fg-subtle text-xs tabular-nums">
              {t("branch.changes", { count: branch.changes })}
            </span>
            {branch.id === current?.id ? <CheckIcon /> : null}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem onClick={() => setCreating(true)}>
          <PlusIcon />
          <span className="min-w-0 flex-1 truncate">{t("branch.new")}</span>
          {free ? <ProBadge /> : null}
        </MenuItem>
        {current ? (
          <MenuItem danger onClick={() => setDeleting(true)}>
            <TrashIcon />
            {t("branch.delete", { name: current.name })}
          </MenuItem>
        ) : null}
      </Menu>
      <NewBranchDialog open={creating} onOpenChange={setCreating} />
      {current ? (
        <DeleteBranchDialog open={deleting} onOpenChange={setDeleting} branch={current} changes={changes} />
      ) : null}
    </>
  );
}

function NewBranchDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const switchTo = useSwitchBranch();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [limited, setLimited] = useState(false);
  const [pending, setPending] = useState(false);
  const free = usePlan() === "free";

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    setPending(true);
    setError(undefined);
    setLimited(false);
    try {
      const branch = await api.createBranch(name.trim());
      await switchTo(branch.name);
      setName("");
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof ApiError ? errorText(cause, t) : t("branch.createFailed"));
      setLimited(isPlanLimit(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={
        free ? (
          <span className="inline-flex items-center gap-2">
            {t("branch.newTitle")}
            <ProBadge />
          </span>
        ) : (
          t("branch.newTitle")
        )
      }
      description={t("branch.newBody")}
      footer={
        <>
          <Button variant="ghost-muted" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" loading={pending} disabled={free || !name.trim()} onClick={() => void submit()}>
            {t("branch.create")}
          </Button>
        </>
      }
    >
      <form onSubmit={submit} noValidate>
        <Field label={t("branch.name")} htmlFor="branch-name" help={t("branch.nameHelp")} error={error}>
          <Input
            id="branch-name"
            value={name}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            placeholder="spring-campaign"
            aria-invalid={error ? true : undefined}
            onChange={(event) => setName(event.target.value.toLowerCase().replace(/\s+/g, "-"))}
            className="font-mono"
          />
        </Field>
        {free && !limited ? <UpgradePrompt message={t("billing.limit.branches")} /> : null}
        {limited ? <UpgradePrompt /> : null}
      </form>
    </Dialog>
  );
}

function DeleteBranchDialog({
  open,
  onOpenChange,
  branch,
  changes,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly branch: Branch;
  readonly changes: number;
}) {
  const { t } = useI18n();
  const switchTo = useSwitchBranch();
  const [pending, setPending] = useState(false);
  const remove = async () => {
    setPending(true);
    try {
      await api.deleteBranch(branch.name);
      await switchTo(null);
      onOpenChange(false);
    } finally {
      setPending(false);
    }
  };
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("branch.deleteTitle", { name: branch.name })}
      description={t("branch.deleteBody", { count: changes })}
      confirmLabel={t("branch.deleteConfirm")}
      pending={pending}
      onConfirm={() => void remove()}
    />
  );
}

/** The strip across the top of the panel while the admin works on a branch. */
export function BranchBanner({ branch, request }: { readonly branch: Branch; readonly request?: number | undefined }) {
  const { t, rich } = useI18n();
  const switchTo = useSwitchBranch();
  const [opening, setOpening] = useState(false);
  return (
    <div
      role="status"
      className="flex min-h-10 shrink-0 items-center gap-2 border-line border-b bg-info/8 py-1 pr-2.5 pl-4 max-md:pt-[calc(0.25rem+env(safe-area-inset-top))] [&>svg]:size-4 [&>svg]:shrink-0"
    >
      <BranchIcon className="text-info" />
      <p className="m-0 min-w-0 flex-1 truncate">
        {rich("branch.youreOn", { name: <strong className="font-medium text-fg">{branch.name}</strong> })}
        <span className="hidden text-fg-muted md:inline"> {t("branch.bannerHint")}</span>
      </p>
      <Button size="sm" variant="ghost-muted" onClick={() => void switchTo(null)}>
        {t("branch.switchToMain")}
      </Button>
      {request ? (
        <Link
          to="/change-requests/$number"
          params={{ number: String(request) }}
          className={buttonClass({ size: "sm" }, "no-underline")}
        >
          <PullRequestIcon />
          {t("request.view", { number: request })}
        </Link>
      ) : (
        <Button size="sm" onClick={() => setOpening(true)}>
          <PullRequestIcon />
          {t("request.open")}
        </Button>
      )}
      <OpenRequestDialog branch={branch.name} open={opening} onOpenChange={setOpening} />
    </div>
  );
}
