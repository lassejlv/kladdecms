import { cn } from "../lib/cn";

export type SaveState = "idle" | "dirty" | "saving" | "saved" | "failed";

const labels: Record<SaveState, string> = {
  idle: "",
  dirty: "Unsaved changes",
  saving: "Saving…",
  saved: "Saved",
  failed: "Not saved",
};

/** The quiet save line in the page bar; it shimmers while a save is in flight. */
export function SaveStateLine({ state }: { readonly state: SaveState }) {
  if (state === "idle") return null;
  return (
    <span
      role="status"
      className={cn(
        "ml-2 shrink-0 text-xs",
        state === "failed" ? "text-danger" : "text-fg-subtle",
        state === "saving" &&
          "bg-[linear-gradient(90deg,var(--fg-subtle)_40%,var(--fg)_50%,var(--fg-subtle)_60%)] bg-[length:250%_100%] bg-clip-text text-transparent motion-safe:animate-[shimmer_1.7s_linear_infinite]",
      )}
    >
      {labels[state]}
    </span>
  );
}
