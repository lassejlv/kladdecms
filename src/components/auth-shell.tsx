import type { ReactNode } from "react";
import { LanguagePicker } from "./language-picker";

/** The centred column every signed-out screen uses: mark, title, one line, a card, then the language. */
export function AuthShell({
  title,
  lede,
  children,
  footer,
}: {
  readonly title: string;
  readonly lede: ReactNode;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}) {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="flex w-full max-w-[360px] flex-col gap-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="grid size-9 place-items-center rounded-control bg-fg font-medium text-base text-ground">
            k
          </span>
          <div>
            <h1 className="m-0 font-medium text-xl tracking-tight">{title}</h1>
            <p className="m-0 mt-1 text-fg-muted [overflow-wrap:anywhere]">{lede}</p>
          </div>
        </div>
        <div className="flex flex-col gap-4 rounded-shell bg-panel p-6 shadow-panel">{children}</div>
        {footer ? <p className="m-0 text-center text-fg-muted">{footer}</p> : null}
        <LanguagePicker size="sm" className="self-center text-fg-muted" />
      </div>
    </main>
  );
}

export const authLink = "font-medium text-link no-underline underline-offset-3 hover:underline";

export function FormError({ children }: { readonly children: ReactNode }) {
  return (
    <p role="alert" className="m-0 text-danger text-xs [overflow-wrap:anywhere]">
      {children}
    </p>
  );
}
