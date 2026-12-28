/**
 * onboarding/guideTypes — runtime validator for guide JSON.
 *
 * Bad remote payloads (or hand-edited tour files) must be dropped
 * instead of crashing the renderer, so every required field is pinned.
 */
import { describe, it, expect } from 'vitest';
import { normalizeGuide } from '../guideTypes';

const validGuide = {
  uuid: 'guide-1',
  name: '欢迎',
  type: 'tour',
  pagePath: '/stage',
  featureKey: 'welcome',
  steps: [
    {
      title: '第一步',
      description: 'desc',
      placement: 'right',
      target: { kind: 'dataGuideId', value: 'nav.stage' },
    },
    { title: '缺少 target 也要保留' },
    { description: 'no title -> dropped' },
  ],
};

describe('normalizeGuide', () => {
  it('parses a valid guide and applies defaults', () => {
    const guide = normalizeGuide(validGuide);
    expect(guide).not.toBeNull();
    expect(guide!.uuid).toBe('guide-1');
    expect(guide!.trigger).toBe('auto');
    expect(guide!.enabled).toBe(true);
    expect(guide!.status).toBe('published');
    expect(guide!.priority).toBe(0);
    expect(guide!.pagePath).toBe('/stage');
  });

  it('drops steps without a title but keeps the rest', () => {
    const guide = normalizeGuide(validGuide)!;
    expect(guide.steps).toHaveLength(2);
    expect(guide.steps![0].target).toEqual({ kind: 'dataGuideId', value: 'nav.stage' });
    expect(guide.steps![1].target).toBeUndefined();
  });

  it('rejects records missing uuid / name / type', () => {
    expect(normalizeGuide({ name: 'x', type: 'tour' })).toBeNull();
    expect(normalizeGuide({ uuid: 'x', type: 'tour' })).toBeNull();
    expect(normalizeGuide({ uuid: 'x', name: 'y' })).toBeNull();
  });

  it('rejects unknown guide types', () => {
    expect(normalizeGuide({ uuid: 'x', name: 'y', type: 'banner' })).toBeNull();
  });

  it('rejects non-object input', () => {
    expect(normalizeGuide(null)).toBeNull();
    expect(normalizeGuide('nope')).toBeNull();
    expect(normalizeGuide([])).toBeNull();
  });

  it('keeps manual trigger and normalizes invalid frequency modes away', () => {
    const guide = normalizeGuide({
      uuid: 'g2',
      name: 'n',
      type: 'tour',
      trigger: 'manual',
      frequency: { mode: 'bogus', cooldownHours: 3 },
    })!;
    expect(guide.trigger).toBe('manual');
    expect(guide.frequency.mode).toBeUndefined();
    expect(guide.frequency.cooldownHours).toBe(3);
  });
});
