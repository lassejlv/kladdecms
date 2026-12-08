import { Menu as Base } from "@base-ui/react/menu";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { cn } from "../../lib/cn";
import { groupLabelClass, itemClass, popupSurface, separatorClass } from "./overlay";

export function Menu({
  trigger,
  children,
  align = "end",
  side = "bottom",
  width = "w-56",
}: {
  readonly trigger: ReactElement;
  readonly children: ReactNode;
  readonly align?: "start" | "center" | "end";
  readonly side?: "top" | "bottom";
  readonly width?: string;
}) {
  return (
    <Base.Root>
      <Base.Trigger render={trigger} />
      <Base.Portal>
        <Base.Positioner sideOffset={4} align={align} side={side} className="z-50 outline-none">
          <Base.Popup className={cn(popupSurface, width)}>{children}</Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

export function MenuItem({
  danger,
  className,
  ...props
}: ComponentProps<typeof Base.Item> & { readonly danger?: boolean }) {
  return (
    <Base.Item
      className={cn(itemClass, danger && "text-danger [&_svg]:text-danger", className as string | undefined)}
      {...props}
    />
  );
}

export const MenuSeparator = () => <Base.Separator className={separatorClass} />;

export const MenuLabel = ({ children }: { readonly children: ReactNode }) => (
  <div className={groupLabelClass}>{children}</div>
);
