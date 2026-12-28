/**
 * services/memory/store — DEPRECATED shim (Sub-Plan E U6)
 *
 * The long-term memory store has moved to `services/memories.ts`.
 * This file is kept as a thin re-export so old `import { memoryStore }
 * from './memory/store'` paths keep working. New code should import
 * directly from `services/memories`.
 *
 * Removal plan: delete this file in Sub-Plan F-1 (cleanup), once
 * all callers have been migrated.
 */
export { memoryStore } from '../memories';
