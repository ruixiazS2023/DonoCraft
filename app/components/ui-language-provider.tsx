'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next, useTranslation } from 'react-i18next';
import english from '../../shared/ui-english.json';
import { parseUiLanguage, uiLanguageStorageKey, type UiLanguage } from '../lib/ui-language';
import { translateUiText } from '../../shared/ui-language.cjs';
import { getDesktopBridge } from '../lib/desktop-bridge';

const LanguageContext = createContext<{ language: UiLanguage; setLanguage: (language: UiLanguage) => void; storageError: boolean } | null>(null);

export function UiLanguageProvider({ children }: { children: ReactNode }) {
  const [i18n] = useState(() => {
    const instance = createInstance();
    void instance.use(initReactI18next).init({
      lng: 'zh-CN', fallbackLng: 'zh-CN', supportedLngs: ['zh-CN', 'en'], initAsync: false,
      keySeparator: false, nsSeparator: false, returnNull: false,
      resources: { en: { translation: english }, 'zh-CN': { translation: Object.fromEntries(Object.keys(english).map(key => [key, key])) } },
      interpolation: { escapeValue: false }, react: { useSuspense: false },
    });
    return instance;
  });
  const [language, updateLanguage] = useState<UiLanguage>('zh-CN');
  const [storageError, setStorageError] = useState(false);
  const apply = useCallback((next: UiLanguage) => {
    updateLanguage(next);
    void i18n.changeLanguage(next);
    document.documentElement.lang = next;
    void getDesktopBridge()?.setUiLanguage(next).catch(() => {});
  }, [i18n]);
  useEffect(() => {
    try { apply(parseUiLanguage(localStorage.getItem(uiLanguageStorageKey))); }
    catch { setStorageError(true); }
    const sync = (event: StorageEvent) => { if (event.key === uiLanguageStorageKey || event.key === null) apply(parseUiLanguage(event.newValue)); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [apply]);
  const setLanguage = useCallback((value: UiLanguage) => {
    const next = parseUiLanguage(value);
    apply(next);
    try { localStorage.setItem(uiLanguageStorageKey, next); setStorageError(false); }
    catch { setStorageError(true); }
  }, [apply]);
  const value = useMemo(() => ({ language, setLanguage, storageError }), [language, setLanguage, storageError]);
  return <LanguageContext.Provider value={value}><I18nextProvider i18n={i18n}><title>{language === 'en' ? 'DonoCraft | AI Video Studio' : 'DonoCraft | AI 视频制作台'}</title>{children}</I18nextProvider></LanguageContext.Provider>;
}

export function useUiLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error('UiLanguageProvider is required');
  return context;
}

export function useUiTranslation() {
  const { i18n, t: translate } = useTranslation();
  const { language } = useUiLanguage();
  const t = useCallback((text: string | null | undefined, values?: Record<string, unknown>): string =>
    translateUiText(i18n, text ?? '', values), [i18n, translate]);
  return { t, language };
}
