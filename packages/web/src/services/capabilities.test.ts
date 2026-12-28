/**
 * Tests for capabilities.ts — CAPABILITY_CATALOG + capabilityToLabel
 */
import { describe, it, expect } from 'vitest';
import {
  CAPABILITY_CATALOG,
  isKnownCapability,
  capabilityToLabel,
} from './capabilities';

describe('CAPABILITY_CATALOG', () => {
  it('has 9 entries', () => {
    expect(CAPABILITY_CATALOG).toHaveLength(9);
  });

  it('every entry has value, labelKey, and kind', () => {
    for (const entry of CAPABILITY_CATALOG) {
      expect(entry.value).toBeTruthy();
      expect(entry.labelKey).toBeTruthy();
      expect(['generation', 'understanding', 'transformation']).toContain(entry.kind);
    }
  });

  it('contains video-generation', () => {
    const entry = CAPABILITY_CATALOG.find((c) => c.value === 'video-generation');
    expect(entry).toBeTruthy();
    expect(entry!.kind).toBe('generation');
  });

  it('contains text-generation', () => {
    const entry = CAPABILITY_CATALOG.find((c) => c.value === 'text-generation');
    expect(entry).toBeTruthy();
    expect(entry!.kind).toBe('generation');
  });

  it('contains embedding', () => {
    const entry = CAPABILITY_CATALOG.find((c) => c.value === 'embedding');
    expect(entry).toBeTruthy();
    expect(entry!.kind).toBe('transformation');
  });
});

describe('isKnownCapability', () => {
  it('returns true for known capability', () => {
    expect(isKnownCapability('video-generation')).toBe(true);
  });

  it('returns false for unknown capability', () => {
    expect(isKnownCapability('music-generation')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(isKnownCapability('')).toBe(false);
  });
});

describe('capabilityToLabel', () => {
  it('returns resolved label for known capability', () => {
    const translate = (key: string) => {
      if (key === 'capabilities.video-generation') return 'Video Generation';
      return key;
    };
    expect(capabilityToLabel('video-generation', translate)).toBe('Video Generation');
  });

  it('returns raw value for unknown capability', () => {
    const translate = (key: string) => key;
    expect(capabilityToLabel('unknown-cap', translate)).toBe('unknown-cap');
  });

  it('returns value when i18n returns key unchanged', () => {
    const translate = (key: string) => key;
    expect(capabilityToLabel('video-generation', translate)).toBe('video-generation');
  });
});
