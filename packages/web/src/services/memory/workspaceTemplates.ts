/**
 * services/memory/workspaceTemplates — U8
 *
 * Default templates for employee workspace files.
 * These files persist across sessions and encode the agent's
 * memory, personality, and user-model.
 */

export const MEMORY_TEMPLATE = `# Memory

<!-- Persistent facts, preferences, and decisions -->
`;

export const SOUL_TEMPLATE = `# Soul

<!-- Personality, tone, behavioral rules -->
`;

export const USER_TEMPLATE = `# User Profile

<!-- User preferences and traits -->
`;

export function getWorkspaceTemplates(): Record<string, string> {
  return {
    'MEMORY.md': MEMORY_TEMPLATE,
    'SOUL.md': SOUL_TEMPLATE,
    'USER.md': USER_TEMPLATE,
  };
}
