import { describe, it, expect } from 'vitest';
import { BUILTIN_TEMPLATES, getTemplateById } from '../templates';

describe('BUILTIN_TEMPLATES', () => {
  it('has 4 templates', () => {
    expect(BUILTIN_TEMPLATES.length).toBe(4);
  });

  it('all have unique IDs', () => {
    const ids = BUILTIN_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('all have steps with valid kinds', () => {
    const validKinds = new Set(['cut', 'transition', 'music', 'subtitle', 'logo', 'voiceover']);
    for (const t of BUILTIN_TEMPLATES) {
      expect(t.steps.length).toBeGreaterThan(0);
      for (const s of t.steps) {
        expect(validKinds.has(s.kind)).toBe(true);
        expect(s.id).toBeTruthy();
      }
    }
  });

  it('totalDurationMs is positive', () => {
    for (const t of BUILTIN_TEMPLATES) {
      expect(t.totalDurationMs).toBeGreaterThan(0);
    }
  });
});

describe('getTemplateById', () => {
  it('returns the matching template', () => {
    const t = getTemplateById('vlog');
    expect(t).toBeDefined();
    expect(t?.name).toBe('Vlog');
  });

  it('returns undefined for unknown id', () => {
    expect(getTemplateById('unknown')).toBeUndefined();
  });
});
