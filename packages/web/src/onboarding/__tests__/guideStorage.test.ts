/**
 * onboarding/guideStorage — frequency capping + path matching.
 *
 * Storage is injected so the tests never touch the real localStorage
 * and can advance a virtual clock for cooldown assertions.
 */
import { describe, it, expect } from 'vitest';
import {
  canShowGuide,
  markGuideShown,
  matchPagePath,
  type GuideStorageOptions,
} from '../guideStorage';
import type { GuideDefinition } from '../guideTypes';

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function ctx(overrides: Partial<GuideStorageOptions> = {}): GuideStorageOptions {
  return {
    storage: fakeStorage(),
    session: fakeStorage(),
    now: 1_700_000_000_000,
    ...overrides,
  };
}

const onceGuide: Pick<GuideDefinition, 'uuid' | 'frequency'> = {
  uuid: 'g-once',
  frequency: { mode: 'once' },
};

describe('matchPagePath', () => {
  it('wildcard matches everything', () => {
    expect(matchPagePath('*', '/stage')).toBe(true);
    expect(matchPagePath(undefined, '/settings')).toBe(true);
  });

  it('trailing * is a prefix match', () => {
    expect(matchPagePath('/settings/*', '/settings/model')).toBe(true);
    expect(matchPagePath('/settings/*', '/settings')).toBe(false);
  });

  it('exact match', () => {
    expect(matchPagePath('/stage', '/stage')).toBe(true);
    expect(matchPagePath('/stage', '/sessions')).toBe(false);
  });
});

describe('canShowGuide / markGuideShown', () => {
  it('once: shows once then never again', () => {
    const options = ctx();
    expect(canShowGuide(onceGuide, options)).toBe(true);
    markGuideShown(onceGuide, options);
    expect(canShowGuide(onceGuide, options)).toBe(false);
  });

  it('always: keeps showing until maxPerSession caps it', () => {
    const guide: Pick<GuideDefinition, 'uuid' | 'frequency'> = {
      uuid: 'g-always',
      frequency: { mode: 'always', maxPerSession: 1 },
    };
    const options = ctx();
    expect(canShowGuide(guide, options)).toBe(true);
    markGuideShown(guide, options);
    expect(canShowGuide(guide, options)).toBe(false);
  });

  it('daily: shows again on the next day', () => {
    const guide: Pick<GuideDefinition, 'uuid' | 'frequency'> = {
      uuid: 'g-daily',
      frequency: { mode: 'daily' },
    };
    const options = ctx();
    markGuideShown(guide, options);
    expect(canShowGuide(guide, options)).toBe(false);

    const nextDay = ctx({
      storage: options.storage,
      session: options.session,
      now: options.now! + 24 * 3_600_000,
    });
    expect(canShowGuide(guide, nextDay)).toBe(true);
  });

  it('oncePerVersion: re-arms when the version changes', () => {
    const guide: Pick<GuideDefinition, 'uuid' | 'frequency'> = {
      uuid: 'g-version',
      frequency: { mode: 'oncePerVersion' },
    };
    const options = ctx({ version: '1.0.30' });
    markGuideShown(guide, options);
    expect(canShowGuide(guide, options)).toBe(false);
    expect(canShowGuide(guide, { ...options, version: '1.0.31' })).toBe(true);
  });

  it('cooldownHours blocks re-show within the window', () => {
    const guide: Pick<GuideDefinition, 'uuid' | 'frequency'> = {
      uuid: 'g-cooldown',
      frequency: { mode: 'always', cooldownHours: 6 },
    };
    const options = ctx();
    markGuideShown(guide, options);
    expect(canShowGuide(guide, options)).toBe(false);
    expect(canShowGuide(guide, { ...options, now: options.now! + 7 * 3_600_000 })).toBe(true);
  });

  it('force bypasses frequency caps', () => {
    const options = ctx();
    markGuideShown(onceGuide, options);
    expect(canShowGuide(onceGuide, options)).toBe(false);
    expect(canShowGuide(onceGuide, { ...options, force: true })).toBe(true);
  });
});
