import { createRootRoute, HeadContent, Link, Outlet, Scripts, useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { buttonClass } from "../components/ui/button";
import { I18nProvider, useI18n } from "../i18n/context";
import { defaultLocale, type Locale } from "../i18n/locales";
import { en } from "../i18n/messages/en";
import { type Dictionary, loadMessages } from "../i18n/translate";
import { errorText } from "../lib/errors";
import { getRequestLocale } from "../server/locale";
import appCss from "../styles/app.css?url";

export const Route = createRootRoute({
  loader: async () => {
    const { locale, preference } = await getRequestLocale();
    return { locale, preference, messages: await loadMessages(locale) };
  },
  staleTime: Number.POSITIVE_INFINITY,
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "theme-color", content: "#141414" },
      { name: "color-scheme", content: "dark" },
      { title: "kladdecms" },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
      { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
    ],
  }),
  component: () => <Outlet />,
  shellComponent: RootDocument,
  notFoundComponent: NotFound,
  errorComponent: ({ error }) => <ErrorPage error={error} />,
});

function RootDocument({ children }: { children: ReactNode }) {
  const data = useRouterState({
    select: (state) =>
      state.matches[0]?.loaderData as { locale: Locale; preference: Locale | null; messages: Dictionary } | undefined,
  });
  const locale = data?.locale ?? defaultLocale;
  return (
    <html lang={locale} className="dark">
      <head>
        <HeadContent />
      </head>
      <body className="min-h-dvh bg-ground">
        <I18nProvider locale={locale} preference={data?.preference ?? null} messages={data?.messages ?? en}>
          {children}
        </I18nProvider>
        <Scripts />
      </body>
    </html>
  );
}

function NotFound() {
  const { t } = useI18n();
  return <Centered title={t("errors.notFoundTitle")} line={t("errors.notFoundBody")} />;
}

function ErrorPage({ error }: { readonly error: unknown }) {
  const { t } = useI18n();
  return <Centered title={t("errors.pageTitle")} line={errorText(error, t)} />;
}

function Centered({ title, line }: { readonly title: string; readonly line: string }) {
  const { t } = useI18n();
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-2 text-center">
        <h1 className="m-0 font-medium text-lg">{title}</h1>
        <p className="m-0 text-fg-muted [overflow-wrap:anywhere]">{line}</p>
        <Link to="/" className={buttonClass({ variant: "neutral" }, "mt-3")}>
          {t("errors.backToCollections")}
        </Link>
      </div>
    </main>
  );
}
