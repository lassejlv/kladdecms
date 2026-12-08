import { isLocale, requestSignals, resolveLocale } from "./locales";
import { createTranslator, loadMessages } from "./translate";

/**
 * A translator for server-rendered text (mail, the OAuth pages): the user's saved language when there
 * is one, else the request's cookie, Accept-Language and country.
 */
export const requestTranslator = async (request: Request | undefined, preference?: unknown) => {
  const locale = resolveLocale({
    ...(request ? requestSignals(request) : {}),
    preference: isLocale(preference) ? preference : null,
  });
  return { locale, t: createTranslator(locale, await loadMessages(locale)) };
};
