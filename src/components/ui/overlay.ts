import { cn } from "../../lib/cn";

/** Shared surface for menus, select popups and the command palette (Cursor's menu grey). */
export const popupSurface = cn(
  "rounded-popover bg-overlay p-1 text-fg shadow-popover outline-none",
  "origin-[var(--transform-origin)] transition-[opacity,scale] duration-150 ease-out",
  "data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[ending-style]:duration-100",
);

export const itemClass = cn(
  "relative flex min-h-8 cursor-pointer select-none items-center gap-2 rounded-item px-2.5 py-1.5 text-sm text-fg outline-none",
  "data-[highlighted]:bg-fill-selected data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
  "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-icon",
);

export const groupLabelClass = "px-2.5 pt-2 pb-1 font-medium text-fg-subtle text-xs";
export const separatorClass = "mx-1.5 my-1 h-px bg-line";
