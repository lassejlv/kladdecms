import type { ReactNode } from "react";

/** One muted line, centred in its row, with at most one inline action. */
export function Empty({ children }: { readonly children: ReactNode }) {
  return <p className="m-0 px-4 py-12 text-center text-fg-muted [overflow-wrap:anywhere]">{children}</p>;
}

export const inlineLink = "font-medium text-link no-underline hover:underline underline-offset-3";
