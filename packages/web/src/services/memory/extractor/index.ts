/**
 * services/memory/extractor — public façade.
 *
 * Re-exports the LLM orchestrator's main API plus the quick-rule helper.
 * Replaces the prior 353-line monolithic extractor.ts (review fix #23 split).
 */

export {
  extractFromSession,
  type ExtractInput,
  type ExtractResult,
} from './llm';

export {
  extractQuickFacts,
  type QuickContext,
  type QuickMemory,
  type ExtractMessages,
} from './quick';
