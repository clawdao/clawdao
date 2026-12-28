/**
 * i18n 服务 — v0.9.0 使用 i18next + react-i18next
 *
 * 为旧版组件提供兼容的 `i18nService.t()` API，同时支持 react-i18next。
 */

import i18n, { SUPPORTED_LANGUAGES, type LanguageCode } from '../i18n';

export { SUPPORTED_LANGUAGES, type LanguageCode };

export const i18nService = {
  t: (key: string, options?: Record<string, string>): string => {
    return i18n.t(key, options || {}) as string;
  },
};

export const changeLanguage = (lng: LanguageCode): Promise<void> => {
  return i18n.changeLanguage(lng).then(() => undefined);
};

export const getCurrentLanguage = (): string => {
  return i18n.language;
};
