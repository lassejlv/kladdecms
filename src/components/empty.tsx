import type { ComponentType, ReactNode, SVGProps } from "react";
import { cn } from "../lib/cn";

/** One muted line, centred in its row: for empty filters and small sections. */
export function Empty({ children }: { readonly children: ReactNode }) {
  return <p className="m-0 px-4 py-12 text-center text-fg-muted [overflow-wrap:anywhere]">{children}</p>;
}

/**
 * The empty state for a page or a whole list: icon, title, one line and one action, centred as a
 * block. On a page it sits in the upper third instead of floating in the middle of the panel.
 */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  page = false,
}: {
  readonly icon: ComponentType<SVGProps<SVGSVGElement>>;
  readonly title: string;
  readonly children: ReactNode;
  readonly action?: ReactNode;
  readonly page?: boolean;
}) {
  return (
    <div className={cn("flex flex-col items-center px-6 text-center", page ? "pt-[min(18vh,160px)] pb-16" : "py-14")}>
      <span className="mb-4 grid size-11 place-items-center rounded-card bg-fill-selected text-fg-muted shadow-[inset_0_0_0_1px_var(--line)] [&_svg]:size-5">
        <Icon />
      </span>
      <h2 className="m-0 font-medium text-base text-fg">{title}</h2>
      <p className="m-0 mt-1.5 max-w-[360px] text-fg-muted [overflow-wrap:anywhere]">{children}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}

export const inlineLink = "font-medium text-link no-underline hover:underline underline-offset-3";
