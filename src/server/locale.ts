import { createServerFn } from "@tanstack/react-start";
import { isLocale, type Locale, requestSignals, resolveLocale } from "../i18n/locales";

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

/** What "automatic" resolves to: Accept-Language, then country, then English. */
export const getAutoLocale = createServerFn().handler(async () => resolveLocale(await signals(false)));
