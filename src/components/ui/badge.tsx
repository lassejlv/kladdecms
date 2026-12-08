import type { ReactNode } from "react";
import { useI18n } from "../../i18n/context";
import type { EntryStatus } from "../../lib/api";
import { cn } from "../../lib/cn";

const tones = {
  neutral: "bg-fill-selected text-fg-secondary",
  success: "bg-success/12 text-success",
  warning: "bg-warning/12 text-warning",
  danger: "bg-danger/12 text-danger",
  info: "bg-info/12 text-info",
  faint: "text-fg-subtle shadow-[inset_0_0_0_1px_var(--line-strong)]",
} as const;

export function Badge({
  tone = "neutral",
  size = "sm",
  children,
  className,
}: {
  readonly tone?: keyof typeof tones;
  readonly size?: "sm" | "md";
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full font-medium",
        size === "sm" ? "h-5 px-2 text-xs" : "h-6 px-2.5 text-sm",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function StatusBadge({ status, size }: { readonly status: EntryStatus; readonly size?: "sm" | "md" }) {
  const { t } = useI18n();
  return status === "published" ? (
    <Badge tone="success" size={size}>
      <span className="size-1.5 rounded-full bg-current" />
      {t("status.published")}
    </Badge>
  ) : (
    <Badge size={size}>{t("status.draft")}</Badge>
  );
}

export function Kbd({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-kbd px-1.5 font-medium font-sans text-fg-muted text-xs shadow-[inset_0_0_0_1px_var(--line-strong)]",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
