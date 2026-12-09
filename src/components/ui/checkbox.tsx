import { Checkbox as Base } from "@base-ui/react/checkbox";
import type { ReactNode } from "react";
import { CheckIcon } from "../icons";

/** The kit's checkbox: 16px, neutral (never accent), with its label to the right. */
export function Checkbox({
  checked,
  onChange,
  children,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: Base UI's root renders the checkbox control inside the label
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <Base.Root
        checked={checked}
        onCheckedChange={(next) => onChange(next)}
        className="mt-0.5 grid size-4 shrink-0 cursor-pointer place-items-center rounded-check border border-fg/25 bg-fill p-0 outline-none transition-colors duration-150 focus-visible:ring-3 focus-visible:ring-ring data-checked:border-fg data-checked:bg-fg coarse:relative coarse:before:absolute coarse:before:-inset-3.5 coarse:before:content-['']"
      >
        <Base.Indicator className="flex text-ground data-unchecked:hidden [&_svg]:size-3 [&_svg]:stroke-[3]">
          <CheckIcon />
        </Base.Indicator>
      </Base.Root>
      <span className="min-w-0">{children}</span>
    </label>
  );
}
