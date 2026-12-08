import { defaultLocale, type Locale } from "./locales";
import { en } from "./messages/en";
import { createTranslator, type Dictionary, type MessageKey } from "./translate";

interface RootData {
  readonly locale: Locale;
  readonly messages: Dictionary;
}

/** A route's head() with a translated page title, read from the root loader's dictionary. */
export const pageTitle =
  (key: MessageKey) =>
  ({ matches }: { readonly matches: ReadonlyArray<{ readonly loaderData?: unknown }> }) => {
    const root = matches[0]?.loaderData as RootData | undefined;
    const t = createTranslator(root?.locale ?? defaultLocale, root?.messages ?? en);
    return { meta: [{ title: `${t(key)} · kladdecms` }] };
  };
