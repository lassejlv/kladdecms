import { createServerFn } from "@tanstack/react-start";
import { isLocale, type Locale, localeCookie, requestSignals, resolveLocale } from "../i18n/locales";

const signals = async (withPreference: boolean) => {
  const [{ getRequest }, { env }] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("cloudflare:workers"),
  ]);
  const request = getRequest();
  const cookieHeader = request.headers.get("cookie");
  let preference: string | null = null;
  if (withPreference && cookieHeader?.includes("session_token")) {
    const { createAuth } = await import("../services/auth");
    const session = await createAuth(env).api.getSession({ headers: request.headers });
    const language = (session?.user as { language?: unknown } | undefined)?.language;
    preference = typeof language === "string" ? language : null;
  }
  return { ...requestSignals(request, { cookie: withPreference }), preference };
};

/** The interface language for this request: preference, cookie, Accept-Language, country, English. */
export const getRequestLocale = createServerFn().handler(async () => {
  const found = await signals(true);
  return {
    locale: resolveLocale(found),
    preference: isLocale(found.preference) ? (found.preference as Locale) : null,
  };
});

/**
 * Sets the language cookie, or clears it for automatic, and returns the language that now applies:
 * the chosen one, or what Accept-Language and the country resolve to.
 */
export const setLocaleCookie = createServerFn({ method: "POST" })
  .validator((next: unknown): Locale | null => (isLocale(next) ? next : null))
  .handler(async ({ data: next }) => {
    const { setCookie, deleteCookie } = await import("@tanstack/react-start/server");
    if (next) setCookie(localeCookie, next, { path: "/", maxAge: 31_536_000, sameSite: "lax" });
    else deleteCookie(localeCookie, { path: "/" });
    return next ?? resolveLocale(await signals(false));
  });
