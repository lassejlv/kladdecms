import { Dialog as Base } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { useI18n } from "../../i18n/context";
import { cn } from "../../lib/cn";
import { XIcon } from "../icons";
import { Button, buttonClass } from "./button";

export const backdropClass =
  "fixed inset-0 z-50 bg-backdrop transition-opacity duration-200 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 data-[ending-style]:duration-150";

export const dialogMotion =
  "transition-[opacity,scale] duration-200 ease-out data-[starting-style]:scale-[0.96] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.96] data-[ending-style]:opacity-0 data-[ending-style]:duration-150";

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width = "w-[400px]",
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
  readonly footer: ReactNode;
  readonly width?: string;
}) {
  const { t } = useI18n();
  return (
    <Base.Root open={open} onOpenChange={onOpenChange}>
      <Base.Portal>
        <Base.Backdrop className={backdropClass} />
        <Base.Popup
          className={cn(
            "fixed top-1/2 left-1/2 z-50 flex max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-5 rounded-dialog bg-dialog p-6 shadow-dialog outline-none",
            width,
            dialogMotion,
          )}
        >
          <Base.Close
            aria-label={t("common.close")}
            className={buttonClass(
              { variant: "ghost", size: "sm", icon: true },
              "absolute top-4 right-4 text-fg-muted",
            )}
          >
            <XIcon />
          </Base.Close>
          <div className="pr-8">
            <Base.Title className="m-0 font-medium text-lg leading-6 [overflow-wrap:anywhere]">{title}</Base.Title>
            {description ? (
              <Base.Description className="mt-2 text-fg-muted [overflow-wrap:anywhere]">{description}</Base.Description>
            ) : null}
          </div>
          {children}
          <div className="-mx-6 -mb-6 flex justify-end gap-2 border-line border-t px-6 py-4">{footer}</div>
        </Base.Popup>
      </Base.Portal>
    </Base.Root>
  );
}

/** A destructive confirm: the confirm button repeats the verb and is red, like its trigger. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  pending,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  readonly pending?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost-muted" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="danger" loading={pending} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    />
  );
}
