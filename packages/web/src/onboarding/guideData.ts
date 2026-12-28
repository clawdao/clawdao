/**
 * Local guide registry.
 *
 * Drop a new `*.json` file into `src/onboarding/tours/` and it is picked
 * up automatically by Vite — no renderer changes required. The JSON
 * schema is documented in `guideTypes.ts` and mirrors ddn-hub.
 */

import { normalizeGuide, type GuideDefinition } from './guideTypes';

const modules = import.meta.glob<Record<string, unknown>>('./tours/*.json', {
  eager: true,
});

function unwrap(module: Record<string, unknown>): unknown {
  return module.default ?? module;
}

export const GUIDE_DEFINITIONS: GuideDefinition[] = Object.values(modules)
  .map((module) => normalizeGuide(unwrap(module)))
  .filter((guide): guide is GuideDefinition => guide !== null)
  .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

export function findGuideByFeatureKey(featureKey: string): GuideDefinition | undefined {
  return GUIDE_DEFINITIONS.find((guide) => guide.featureKey === featureKey);
}
