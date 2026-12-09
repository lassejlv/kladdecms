# Interface languages

The admin is in English (the source), Danish, Swedish, Norwegian Bokmål, German, Dutch, French and Spanish. Content is never translated; only the interface is.

## Adding or changing a string

1. Add the key to `messages/en.ts`. Each value is a whole sentence. Never build a sentence from translated parts.
2. Add the key to every other file in `messages/`. Typecheck fails until each locale has it, and `test/i18n.test.ts` checks that placeholders match English.
3. Use `{name}` for values. A message with a count is an object `{ one, other }`, and the form comes from `Intl.PluralRules`. Numbers, dates and relative times go through `Intl` in the active language.
4. Translate for meaning, not word by word. Keep product terms as in the table below.

## Terms

| English    | Dansk         | Svenska     | Norsk bokmål  | Deutsch                   | Nederlands           | Français          | Español            |
| ---------- | ------------- | ----------- | ------------- | ------------------------- | -------------------- | ----------------- | ------------------ |
| collection | samling       | samling     | samling       | Sammlung                  | collectie            | collection        | colección          |
| entry      | post          | post        | oppføring     | Eintrag                   | item                 | entrée            | entrada            |
| workspace  | arbejdsområde | arbetsyta   | arbeidsområde | Arbeitsbereich            | werkruimte           | espace de travail | espacio de trabajo |
| project    | projekt       | projekt     | prosjekt      | Projekt                   | project              | projet            | proyecto           |
| publish    | udgive        | publicera   | publisere     | veröffentlichen           | publiceren           | publier           | publicar           |
| unpublish  | afpublicere   | avpublicera | avpublisere   | Veröffentlichung aufheben | publicatie intrekken | dépublier         | despublicar        |
| draft      | kladde        | utkast      | utkast        | Entwurf                   | concept              | brouillon         | borrador           |
| schema     | skema         | schema      | skjema        | Schema                    | schema               | schéma            | esquema            |
| field      | felt          | fält        | felt          | Feld                      | veld                 | champ             | campo              |
| media      | medier        | media       | medier        | Medien                    | media                | médias            | medios             |
| sign in    | log ind       | logga in    | logg inn      | anmelden                  | inloggen             | se connecter      | iniciar sesión     |

Slug, API, URL, Markdown and endpoint stay as they are in every language.

## Voice

- Address the reader informally where the language does so in software: du (da, sv, nb, de), je (nl), tú (es). French uses vous.
- Quotation marks follow the language: “…” (da, en), ”…” (sv), «…» (nb, es), „…“ (de), ‘…’ (nl), « … » (fr).
- French puts a narrow no-break space before ? ! ; and a no-break space before :.
- Sentence case everywhere, as in English.

## How the language is chosen

On the server, per request: the user's saved language, then the `kladde_lang` cookie, then `Accept-Language`, then Cloudflare's country, then English. The page renders in that language, and `<html lang>` matches it. Settings → Account saves a choice to the account; the picker on the signed-out pages sets only the cookie. Verification and reset emails use the same order.

The API stays English. In English the UI shows the API's error messages as they are; the other languages map error codes and validation messages to their own text in `src/lib/errors.ts`.
