import type { ReactNode } from "react";

/** The 48px bar at the top of the work panel: title or breadcrumb left, actions right. */
export function PageBar({ children, actions }: { readonly children: ReactNode; readonly actions?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-line border-b pr-2.5 pl-4">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-fg-muted">{children}</div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function BarTitle({ children }: { readonly children: ReactNode }) {
  return <h1 className="m-0 min-w-0 truncate font-medium text-fg text-sm">{children}</h1>;
}
