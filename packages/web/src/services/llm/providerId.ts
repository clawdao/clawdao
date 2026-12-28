/**
 * providerIdUtil.ts — single source of truth for "renderer's display name
 * → wire id" mapping.
 *
 * 2026-08-20 — Plan 36 follow-up, deep refactor.
 *
 * Background. Before this util existed, THREE places independently derived
 * the wire provider id from a display name with the same broken recipe:
 *
 *   apps/desktop/src/stage/services/ceo-chat-service.ts:950
 *     modelProvider: context.provider.name.toLowerCase().replace(/\s+/g, '')
 *
 *   apps/desktop/src/services/llm/client.ts:96
 *     options.provider.name.toLowerCase().replace(/\s+/g, '')
 *
 *   apps/desktop/src/services/llm/providerAuth.ts:44  (normalizeId)
 *     id.toLowerCase().replace(/\s+/g, '')
 *
 * The recipe collapses whitespace but leaves parentheses alone, so a builtin
 * picker selection like "MiniMax (CN)" produced wire id "minimax(cn)" —
 * which doesn't match pi-ai's catalog key "minimax-cn". Symptoms ranged
 * from "Pinned model not found" (sidcecar-side lookup miss) to
 * "No API key found" (key was saved under "minimax(cn)" but looked up
 * under "minimax-cn").
 *
 * Fix. The wire id MUST match pi-ai's catalog. The catalog keys are
 * the `providerId` field in `apps/desktop/src/services/llm/builtinProviders.ts`,
 * which mirrors pi-ai's source-of-truth in
 * `apps/desktop/src-tauri/resources/embedded/agent-server/node_modules/
 * @earendil-works/pi-ai/dist/providers/*.models.ts`.
 *
 * This util:
 *   1. Looks up the display name in the builtin catalog → returns `providerId`.
 *   2. Falls back to a stricter legacy recipe (lowercase + strip
 *      parens + dash) for custom user-added providers whose display
 *      name is not in the catalog.
 *
 * Replaces all three call sites above with a single import. Adding a
 * new builtin with parens / spaces in its displayName only requires
 * one entry in `builtinProviders.ts` — no more scattered mangling
 * rules to update.
 */

/** Aliases for builtin display names whose natural normalization
 *  wouldn't yield the pi-ai catalog key. Each entry maps a "natural"
 *  wire id (e.g. `minimax(cn)`) to the canonical pi-ai providerId
 *  (e.g. `minimax-cn`). Kept here as a final safety net for
 *  legacy auth.json entries, model files, and bookmarks. */
const LEGACY_ALIAS: Record<string, string> = {
  'minimax(cn)': 'minimax-cn',
  'xai(grok)': 'xai',
  'moonshotai(kimi)': 'moonshotai',
  'moonshotai(cn)': 'moonshotai-cn',
  'z.ai(智谱glm)': 'zai',
  'ollama(local)': 'ollama',
  'lmstudio(local)': 'lmstudio',
  'vllm(local)': 'vllm',
};

import { BUILTIN_PROVIDERS } from './builtinProviders';

const BUILTIN_BY_DISPLAY_NAME: Record<string, string> = Object.fromEntries(
  BUILTIN_PROVIDERS.map((p) => [p.displayName, p.providerId]),
);

/**
 * Normalize a renderer display name (or any legacy mangled form) to the
 * canonical pi-ai provider id.
 *
 * Resolution order:
 *   1. Exact match in builtin catalog's displayName → return `providerId`.
 *   2. Exact match in LEGACY_ALIAS (so old auth.json entries like
 *      `"minimax(cn)"` still resolve to `minimax-cn`).
 *   3. Fallback: lowercase, strip whitespace and parens, replace with
 *      dash. This is the strict recipe — differs from the old broken
 *      one (which kept parens).
 */
export function providerIdFromDisplayName(displayName: string): string {
  if (!displayName) return '';

  const builtinHit = BUILTIN_BY_DISPLAY_NAME[displayName];
  if (builtinHit) return builtinHit;

  const aliasHit = LEGACY_ALIAS[displayName.toLowerCase()];
  if (aliasHit) return aliasHit;

  return displayName
    .toLowerCase()
    .replace(/[()]/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '');
}
