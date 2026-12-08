import { describe, expect, it } from "vitest";
import { localeForCountry, locales, matchAcceptLanguage, resolveLocale } from "../src/i18n/locales";
import { en } from "../src/i18n/messages/en";
import { createTranslator, loadMessages } from "../src/i18n/translate";

describe("resolveLocale", () => {
  const all = { preference: "de", cookie: "sv", acceptLanguage: "fr-FR,fr;q=0.9", country: "DK" };

  it("goes preference, cookie, Accept-Language, country, English", () => {
    expect(resolveLocale(all)).toBe("de");
    expect(resolveLocale({ ...all, preference: null })).toBe("sv");
    expect(resolveLocale({ ...all, preference: null, cookie: null })).toBe("fr");
    expect(resolveLocale({ ...all, preference: null, cookie: null, acceptLanguage: null })).toBe("da");
    expect(resolveLocale({})).toBe("en");
  });

  it("skips values it doesn't support", () => {
    expect(resolveLocale({ preference: "xx", cookie: "klingon", acceptLanguage: "ja,zh;q=0.8", country: "JP" })).toBe(
      "en",
    );
    expect(resolveLocale({ acceptLanguage: "ja, nl-BE;q=0.5", country: "DK" })).toBe("nl");
  });
});

describe("matchAcceptLanguage", () => {
  it("honours q-values and order", () => {
    expect(matchAcceptLanguage("en;q=0.4, da;q=0.9")).toBe("da");
    expect(matchAcceptLanguage("de-AT, en;q=0.8")).toBe("de");
    expect(matchAcceptLanguage("sv;q=0, es")).toBe("es");
    expect(matchAcceptLanguage("*")).toBeNull();
  });

  it("maps Norwegian to bokmål", () => {
    expect(matchAcceptLanguage("no")).toBe("nb");
    expect(matchAcceptLanguage("nn-NO")).toBe("nb");
    expect(matchAcceptLanguage("nb-NO")).toBe("nb");
  });
});

describe("localeForCountry", () => {
  it.each([
    ["DK", "da"],
    ["SE", "sv"],
    ["NO", "nb"],
    ["DE", "de"],
    ["AT", "de"],
    ["CH", "de"],
    ["NL", "nl"],
    ["BE", "nl"],
    ["FR", "fr"],
    ["ES", "es"],
  ])("%s → %s", (country, locale) => expect(localeForCountry(country)).toBe(locale));

  it("has no opinion on other countries", () => expect(localeForCountry("US")).toBeNull());
});

describe("dictionaries", () => {
  const placeholders = (message: unknown) =>
    [...JSON.stringify(message).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

  it.each(locales)("%s has every key, with the same placeholders as English", async (locale) => {
    const messages = await loadMessages(locale);
    expect(Object.keys(messages).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en) as Array<keyof typeof en>) {
      expect(new Set(placeholders(messages[key])), `${locale} ${key}`).toEqual(new Set(placeholders(en[key])));
      const value = messages[key];
      if (typeof value === "string") expect(value.trim(), `${locale} ${key}`).not.toBe("");
    }
  });
});

describe("createTranslator", () => {
  it("fills placeholders and picks plural forms in the locale", async () => {
    const t = createTranslator("da", await loadMessages("da"));
    expect(t("list.entryCount", { count: 1 })).toBe("1 post");
    expect(t("list.entryCount", { count: 1200 })).toBe("1.200 poster");
    expect(t("palette.newEntryIn", { collection: "Artikler" })).toBe("Ny post i Artikler");
  });
});
