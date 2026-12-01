import { createContext, useContext } from "react";
import de, { type Dict } from "./de";
import en from "./en";
import ko from "./ko";

export type Lang = "de" | "en" | "ko";
export type TKey = keyof Dict;

/** Add a language: create xx.ts with the same keys and register it here. */
export const LANGUAGES: { code: Lang; label: string; locale: string; dict: Dict }[] = [
  { code: "de", label: "Deutsch", locale: "de-DE", dict: de },
  { code: "en", label: "English", locale: "en-GB", dict: en },
  { code: "ko", label: "한국어", locale: "ko-KR", dict: ko },
];

export function translator(lang: Lang) {
  const entry = LANGUAGES.find((l) => l.code === lang) ?? LANGUAGES[0];
  const t = (key: TKey | string, vars?: Record<string, string | number>): string => {
    let s = (entry.dict as Record<string, string>)[key] ?? (de as Record<string, string>)[key] ?? key;
    if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, String(v));
    return s;
  };
  return { t, locale: entry.locale, lang: entry.code };
}

export type I18n = ReturnType<typeof translator>;
export const I18nContext = createContext<I18n>(translator("de"));
export const useI18n = () => useContext(I18nContext);
