import { createRootRoute, HeadContent, Link, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { buttonClass } from "../components/ui/button";
import appCss from "../styles/app.css?url";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "dark" },
      { title: "kladdecms" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "data:," },
    ],
  }),
  component: () => <Outlet />,
  shellComponent: RootDocument,
  notFoundComponent: NotFound,
  errorComponent: ({ error }) => (
    <Centered title="Something went wrong" line={error instanceof Error ? error.message : "Try again in a moment."} />
  ),
});

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <head>
        <HeadContent />
      </head>
      <body className="min-h-dvh bg-ground">
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function NotFound() {
  return <Centered title="Page not found" line="The page you opened doesn't exist." />;
}

function Centered({ title, line }: { readonly title: string; readonly line: string }) {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-2 text-center">
        <h1 className="m-0 font-medium text-lg">{title}</h1>
        <p className="m-0 text-fg-muted [overflow-wrap:anywhere]">{line}</p>
        <Link to="/" className={buttonClass({ variant: "neutral" }, "mt-3")}>
          Back to collections
        </Link>
      </div>
    </main>
  );
}
