import type { ReactNode } from "react";
import { useI18n } from "../i18n/context";
import { MenuIcon } from "./icons";
import { useOpenNav } from "./mobile-nav";
import { buttonClass } from "./ui/button";

/**
 * The 48px bar at the top of the work panel: title or breadcrumb left, actions right. On phones it is
 * the app's top bar: the menu button that opens the navigation drawer, the title and the primary action,
 * padded clear of the notch.
 */
export function PageBar({ children, actions }: { readonly children: ReactNode; readonly actions?: ReactNode }) {
  const openNav = useOpenNav();
  const { t } = useI18n();
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-line border-b pr-2.5 pl-4 max-md:h-[calc(3.5rem+env(safe-area-inset-top))] max-md:pt-[env(safe-area-inset-top)] max-md:pr-3 max-md:pl-1.5 max-md:group-data-branch/main:h-14 max-md:group-data-branch/main:pt-0">
      {openNav ? (
        <button
          type="button"
          onClick={openNav}
          aria-label={t("nav.open")}
          className={buttonClass(
            { variant: "ghost", size: "lg", icon: true },
            "md:hidden max-md:size-11 max-md:[&_svg]:size-5",
          )}
        >
          <MenuIcon />
        </button>
      ) : null}
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-fg-muted">{children}</div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function BarTitle({ children }: { readonly children: ReactNode }) {
  return <h1 className="m-0 min-w-0 truncate font-medium text-fg text-sm">{children}</h1>;
}
