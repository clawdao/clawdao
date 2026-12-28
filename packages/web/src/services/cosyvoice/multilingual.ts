/**
 * multilingual — voice cloning across multiple languages (v1.0.14).
 */
export const SUPPORTED_LANGUAGES = ['zh', 'en', 'ja', 'ko', 'fr', 'mul'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];

export const LANGUAGE_LABELS: Record<Language, { native: string; english: string }> = {
  zh: { native: '中文', english: 'Chinese' },
  en: { native: 'English', english: 'English' },
  ja: { native: '日本語', english: 'Japanese' },
  ko: { native: '한국어', english: 'Korean' },
  fr: { native: 'Français', english: 'French' },
  mul: { native: '多语言', english: 'Multilingual' },
};

export const LANGUAGE_MODELS: Record<Language, string> = {
  zh: 'CosyVoice-300M',
  en: 'CosyVoice-300M-English',
  ja: 'CosyVoice-300M-Japanese',
  ko: 'CosyVoice-300M-Korean',
  fr: 'CosyVoice-300M-Multilingual',
  mul: 'CosyVoice-300M-Multilingual',
};

export function isValidLanguage(lang: string): lang is Language {
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(lang);
}

export function getModelForLanguage(lang: Language): string {
  return LANGUAGE_MODELS[lang];
}
