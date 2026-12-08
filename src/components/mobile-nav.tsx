import { Drawer } from "@base-ui/react/drawer";
import { createContext, type ReactNode, useContext } from "react";
import { useI18n } from "../i18n/context";

const OpenNav = createContext<(() => void) | null>(null);

/** Opens the navigation drawer on phones; null outside the app shell. */
export const useOpenNav = () => useContext(OpenNav);

/**
 * Below 768px the sidebar lives in this drawer: it slides in from the left over a backdrop, follows
 * the finger when swiped closed, traps focus and keeps the page behind from scrolling.
 */
export function MobileNav({
  open,
  onOpenChange,
  nav,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly nav: ReactNode;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <OpenNav.Provider value={() => onOpenChange(true)}>
      {children}
      <Drawer.Root open={open} onOpenChange={onOpenChange} swipeDirection="left">
        <Drawer.Portal>
          <Drawer.Backdrop className="fixed inset-0 bg-backdrop opacity-[calc(1-var(--drawer-swipe-progress))] transition-opacity duration-[450ms] ease-[cubic-bezier(0.32,0.72,0,1)] data-ending-style:opacity-0 data-starting-style:opacity-0 data-swiping:duration-0 data-ending-style:duration-[calc(var(--drawer-swipe-strength)*400ms)] md:hidden" />
          <Drawer.Viewport className="fixed inset-0 flex items-stretch justify-start md:hidden">
            <Drawer.Popup className="flex h-full w-[min(18rem,calc(100vw-3.5rem))] flex-col overflow-y-auto overscroll-contain bg-ground pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] shadow-dialog outline-none [transform:translateX(var(--drawer-swipe-movement-x))] transition-transform duration-[450ms] ease-[cubic-bezier(0.32,0.72,0,1)] data-ending-style:[transform:translateX(-100%)] data-starting-style:[transform:translateX(-100%)] data-swiping:select-none data-ending-style:duration-[calc(var(--drawer-swipe-strength)*400ms)]">
              <Drawer.Title className="sr-only">{t("nav.sidebar")}</Drawer.Title>
              {/* A tapped link closes the drawer, even when it points at the page already open. */}
              {/* biome-ignore lint/a11y/noStaticElementInteractions: delegates clicks from the links inside */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard activation of a link fires the same click */}
              <div
                className="contents"
                onClick={(event) => {
                  if ((event.target as Element).closest("a[href]")) onOpenChange(false);
                }}
              >
                {nav}
              </div>
            </Drawer.Popup>
          </Drawer.Viewport>
        </Drawer.Portal>
      </Drawer.Root>
    </OpenNav.Provider>
  );
}
