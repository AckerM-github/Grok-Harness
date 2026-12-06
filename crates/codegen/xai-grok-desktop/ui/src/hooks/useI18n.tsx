import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { createTranslator, readLangPref, resolveLang, writeLangPref } from "../lib/i18n";
import type { Lang, LangPref, Translate } from "../lib/i18n";

interface I18nContextValue {
  /** What the user picked ("auto" follows the webview locale). */
  pref: LangPref;
  /** The locale actually in use. */
  lang: Lang;
  setPref: (pref: LangPref) => void;
  t: Translate;
}

const fallbackT = createTranslator("en");

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [pref, setPrefState] = useState<LangPref>(() => readLangPref());
  const lang = resolveLang(pref);
  const t = useMemo(() => createTranslator(lang), [lang]);

  // Keep <html lang> honest so the webview picks the right font stack and
  // hyphenation rules for the copy we render.
  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  }, [lang]);

  const setPref = useCallback((next: LangPref) => {
    setPrefState(next);
    writeLangPref(next);
  }, []);

  const value = useMemo<I18nContextValue>(() => ({ pref, lang, setPref, t }), [pref, lang, setPref, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/**
 * Components stay renderable outside the provider (isolated tests, the odd
 * portal) by falling back to English instead of throwing.
 */
export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext);
  if (value === null) {
    return { pref: "en", lang: "en", setPref: () => undefined, t: fallbackT };
  }
  return value;
}
