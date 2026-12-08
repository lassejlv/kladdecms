import { Switch as Base } from "@base-ui/react/switch";
import { cn } from "../../lib/cn";

/** Neutral switch: ink track when on, never the accent. */
export function Switch({
  checked,
  onChange,
  id,
  className,
  disabled,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly id?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly "aria-label"?: string;
  readonly "aria-describedby"?: string;
}) {
  return (
    <Base.Root
      id={id}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      disabled={disabled}
      checked={checked}
      onCheckedChange={onChange}
      className={cn(
        "relative inline-flex h-[18px] w-8 shrink-0 cursor-pointer rounded-full bg-fill-strong p-0.5 shadow-[inset_0_1px_2px_rgb(0_0_0/0.3)] outline-none transition-colors duration-200",
        "focus-visible:ring-3 focus-visible:ring-ring data-[checked]:bg-fg data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50",
        className,
      )}
    >
      <Base.Thumb className="size-3.5 rounded-full bg-[#e5e5e5] shadow-[0_1px_2px_rgb(0_0_0/0.4)] transition-transform duration-200 ease-out data-[checked]:translate-x-3.5 data-[checked]:bg-ground data-[checked]:shadow-none" />
    </Base.Root>
  );
}
