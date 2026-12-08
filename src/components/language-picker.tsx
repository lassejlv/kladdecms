import { useI18n } from "../i18n/context";
import { isLocale, type Locale, localeNames, locales } from "../i18n/locales";
import { Select } from "./ui/select";

const auto = "auto";

/**
 * The interface language, each named in its own language. Signed out it only sets the cookie; in
 * settings it also saves the choice on the account and offers Automatic.
 */
export function LanguagePicker({
  account = false,
  id,
  size,
  className,
}: {
  readonly account?: boolean;
  readonly id?: string;
  readonly size?: "sm" | "md";
  readonly className?: string;
}) {
  const { locale, preference, t, setLocale } = useI18n();
  const languages = locales.map((value) => ({ value, label: localeNames[value] }));
  const options: ReadonlyArray<{ value: Locale | typeof auto; label: string }> = account
    ? [{ value: auto, label: t("language.automatic") }, ...languages]
    : languages;
  return (
    <Select
      id={id}
      size={size}
      className={className}
      aria-label={t("language.label")}
      value={account ? (preference ?? auto) : locale}
      options={options}
      onChange={(next) => void setLocale(isLocale(next) ? next : null, { persist: account })}
    />
  );
}
