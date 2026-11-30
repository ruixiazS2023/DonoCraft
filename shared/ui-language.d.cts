import type { i18n } from 'i18next';
export type UiLanguage = 'zh-CN' | 'en';
export const uiLanguageStorageKey: string;
export function parseUiLanguage(value: unknown): UiLanguage;
export function translateUiText(instance: i18n, text: string, values?: Record<string, unknown>): string;
