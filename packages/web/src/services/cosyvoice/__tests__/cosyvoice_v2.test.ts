import { describe, it, expect } from 'vitest';
import { HeuristicQualityEvaluator } from '../qualityEvaluator';
import {
  SUPPORTED_LANGUAGES,
  LANGUAGE_LABELS,
  LANGUAGE_MODELS,
  isValidLanguage,
  getModelForLanguage,
} from '../multilingual';

describe('HeuristicQualityEvaluator', () => {
  const ev = new HeuristicQualityEvaluator();

  it('returns a quality score', async () => {
    const s = await ev.evaluate('/path/to/clone.wav', '/path/to/ref.wav');
    expect(s.similarity).toBeGreaterThanOrEqual(0);
    expect(s.similarity).toBeLessThanOrEqual(1);
    expect(s.mos).toBeGreaterThanOrEqual(1);
    expect(s.mos).toBeLessThanOrEqual(5);
    expect(s.snr).toBeGreaterThanOrEqual(0);
    expect(['excellent', 'good', 'fair', 'poor']).toContain(s.recommendation);
  });

  it('boosts similarity when reference audio is provided', async () => {
    const withRef = await ev.evaluate('/path/a.wav', '/path/ref.wav');
    const without = await ev.evaluate('/path/a.wav');
    expect(withRef.similarity).toBeGreaterThan(without.similarity);
  });

  it('classifies recommendations consistently', async () => {
    const s = await ev.evaluate('/path/test.wav', '/path/ref.wav');
    const expected = s.similarity >= 0.85 ? 'excellent'
      : s.similarity >= 0.70 ? 'good'
      : s.similarity >= 0.50 ? 'fair'
      : 'poor';
    expect(s.recommendation).toBe(expected);
  });
});

describe('multilingual', () => {
  it('exposes 6 supported languages', () => {
    expect(SUPPORTED_LANGUAGES.length).toBe(6);
    expect(SUPPORTED_LANGUAGES).toContain('zh');
    expect(SUPPORTED_LANGUAGES).toContain('en');
    expect(SUPPORTED_LANGUAGES).toContain('mul');
  });

  it('provides native + english labels for each language', () => {
    for (const lang of SUPPORTED_LANGUAGES) {
      const label = LANGUAGE_LABELS[lang];
      expect(label.native).toBeTruthy();
      expect(label.english).toBeTruthy();
    }
  });

  it('maps each language to a model name', () => {
    for (const lang of SUPPORTED_LANGUAGES) {
      expect(LANGUAGE_MODELS[lang]).toMatch(/^CosyVoice-300M/);
    }
  });

  it('isValidLanguage validates correctly', () => {
    expect(isValidLanguage('zh')).toBe(true);
    expect(isValidLanguage('en')).toBe(true);
    expect(isValidLanguage('xx')).toBe(false);
    expect(isValidLanguage('')).toBe(false);
  });

  it('getModelForLanguage returns the correct model', () => {
    expect(getModelForLanguage('zh')).toBe('CosyVoice-300M');
    expect(getModelForLanguage('en')).toBe('CosyVoice-300M-English');
    expect(getModelForLanguage('mul')).toBe('CosyVoice-300M-Multilingual');
  });
});
