import type { Translate } from "../i18n/translate";
import { cn } from "../lib/cn";

export type SaveState = "idle" | "dirty" | "saving" | "saved" | "failed";

export interface StatusLine {
  readonly text: string;
  readonly tone?: "danger" | "warning";
  readonly shimmer?: boolean;
}

/** The quiet status line in the page bar; it shimmers while a save is in flight. */
export function SaveStateLine({ line, className }: { readonly line: StatusLine | null; readonly className?: string }) {
  if (!line) return null;
  return (
    <span
      role="status"
      className={cn(
        "ml-2 flex shrink-0 items-center gap-1.5 text-xs",
        className,
        line.tone === "danger" ? "text-danger" : "text-fg-subtle",
        line.shimmer &&
          "bg-[linear-gradient(90deg,var(--fg-subtle)_40%,var(--fg)_50%,var(--fg-subtle)_60%)] bg-[length:250%_100%] bg-clip-text text-transparent motion-safe:animate-[shimmer_1.7s_linear_infinite]",
      )}
    >
      {line.tone === "warning" ? <span className="size-1.5 rounded-full bg-warning" aria-hidden /> : null}
      <span className="min-w-0 truncate">{line.text}</span>
    </span>
  );
}

/** The status line for a form with an explicit save (the schema builder). */
export const lineFor = (state: SaveState, t: Translate): StatusLine | null =>
  state === "saving"
    ? { text: t("save.saving"), shimmer: true }
    : state === "failed"
      ? { text: t("save.failed"), tone: "danger" }
      : state === "dirty"
        ? { text: t("save.unsaved"), tone: "warning" }
        : state === "saved"
          ? { text: t("save.saved") }
          : null;
