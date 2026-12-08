import {
  createContext,
  createElement,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { api } from "../lib/api";
import { getAutoLocale } from "../server/locale";
import { type Locale, localeCookie } from "./locales";
import {
  createTranslator,
  type Dictionary,
  loadMessages,
  type MessageKey,
  type Params,
  type Translate,
} from "./translate";

interface I18n {
  readonly locale: Locale;
  /** The language saved on the account, or null for automatic. */
  readonly preference: Locale | null;
  readonly t: Translate;
  /** t for a sentence with React nodes in it, like an emphasised email: rich(key, { email: <b>…</b> }). */
  readonly rich: (key: MessageKey, nodes: Readonly<Record<string, ReactNode>>, params?: Params) => ReactNode;
  /**
   * Switches the interface language now, without a reload. Null means automatic. It always sets the
   * language cookie; with persist it also saves the choice on the signed-in account.
   */
  readonly setLocale: (locale: Locale | null, options?: { readonly persist?: boolean }) => Promise<void>;
}

const I18nContext = createContext<I18n | null>(null);

export function I18nProvider({
  locale,
  preference,
  messages,
  children,
}: {
  readonly locale: Locale;
  readonly preference: Locale | null;
  readonly messages: Dictionary;
  readonly children: ReactNode;
}) {
  const [state, setState] = useState({ locale, preference, messages });

  useEffect(() => setState({ locale, preference, messages }), [locale, preference, messages]);

  const setLocale = useCallback(async (next: Locale | null, { persist = false } = {}) => {
    if (persist) await api.updateUser({ language: next });
    document.cookie = next
      ? `${localeCookie}=${next}; path=/; max-age=31536000; samesite=lax`
      : `${localeCookie}=; path=/; max-age=0; samesite=lax`;
    const resolved = next ?? (await getAutoLocale());
    const loaded = await loadMessages(resolved);
    document.documentElement.lang = resolved;
    setState((current) => ({
      locale: resolved,
      preference: persist ? next : current.preference,
      messages: loaded,
    }));
  }, []);

  const value = useMemo<I18n>(() => {
    const t = createTranslator(state.locale, state.messages);
    const rich: I18n["rich"] = (key, nodes, params) =>
      createElement(
        Fragment,
        null,
        ...t(key, params)
          .split(/\{(\w+)\}/)
          .map((part, index) => (index % 2 === 1 ? (nodes[part] ?? part) : part)),
      );
    return { locale: state.locale, preference: state.preference, t, rich, setLocale };
  }, [state, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export const useI18n = () => {
  const context = useContext(I18nContext);
  if (!context) throw new Error("useI18n needs an I18nProvider");
  return context;
};
