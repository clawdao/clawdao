/**
 * services/memory/memory — DEPRECATED shim (Sub-Plan E U6)
 *
 * The memory service re-export has moved to `services/memories.ts`.
 * This file remains so that
 *   `import { memoryStore } from './services/memory/memory'`
 * continues to resolve. New code should import from `services/memories`.
 */
export { memoryStore } from './store';
