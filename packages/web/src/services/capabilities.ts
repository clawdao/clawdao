/**
 * CAPABILITY_CATALOG — controlled vocabulary for ModelEntry.capabilities
 *
 * Each capability has:
 * - `value`: the stable string used in code (stored in ModelEntry.capabilities[])
 * - `labelKey`: dot-separated i18n key for human-readable label
 * - `kind`: semantic grouping — 'generation', 'understanding', or 'transformation'
 *
 * New capabilities are added by pushing to this array. No ModelEntry
 * interface change needed. The reducer rejects unknown values at the
 * boundary (see modelSlice.ts addModel / updateModel).
 *
 * Inspired by aigcpanel's `allFunctions` pattern
 * (~/Documents/projects/ai/apps/aigcpanel/src/lib/aigcpanel.ts).
 */

export interface CapabilityEntry {
  value: string;
  labelKey: string;
  kind: 'generation' | 'understanding' | 'transformation';
}

export const CAPABILITY_CATALOG: CapabilityEntry[] = [
  { value: 'text-generation', labelKey: 'capabilities.text-generation', kind: 'generation' },
  { value: 'text-understanding', labelKey: 'capabilities.text-understanding', kind: 'understanding' },
  { value: 'image-generation', labelKey: 'capabilities.image-generation', kind: 'generation' },
  { value: 'image-understanding', labelKey: 'capabilities.image-understanding', kind: 'understanding' },
  { value: 'video-generation', labelKey: 'capabilities.video-generation', kind: 'generation' },
  { value: 'omni-realtime', labelKey: 'capabilities.omni-realtime', kind: 'generation' },
  { value: 'speech-synthesis', labelKey: 'capabilities.speech-synthesis', kind: 'generation' },
  { value: 'speech-recognition', labelKey: 'capabilities.speech-recognition', kind: 'understanding' },
  { value: 'embedding', labelKey: 'capabilities.embedding', kind: 'transformation' },
];

/** Known capability values (derived set for O(1) lookups) */
const KNOWN_VALUES: ReadonlySet<string> = new Set(CAPABILITY_CATALOG.map((c) => c.value));

/**
 * Check whether a capability value is in the controlled vocabulary.
 * Pure function; no I/O.
 */
export function isKnownCapability(value: string): boolean {
  return KNOWN_VALUES.has(value);
}

/**
 * Resolve a capability value to its i18n label.
 *
 * @param value - the capability value (e.g. 'video-generation')
 * @param translate - the i18n translate function (from react-i18next useTranslation)
 * @returns the resolved label, or the raw value as fallback
 */
export function capabilityToLabel(value: string, translate: (key: string) => string): string {
  const entry = CAPABILITY_CATALOG.find((c) => c.value === value);
  if (!entry) return value;
  const label = translate(entry.labelKey);
  // If i18n returns the key unchanged (key not found), fall back to value
  return label === entry.labelKey ? value : label;
}
