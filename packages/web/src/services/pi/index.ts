/**
 * services/pi — Browser-compatible public exports.
 *
 * v1.0.25-pi — ceoSession re-exports removed (module deleted; its
 * contents inlined into piRuntimeManager.ts where the singleton
 * actually lives). CEO chat goes through ceo-chat-service.ts →
 * createCeoSessionViaGateway (HTTP Gateway) — never this layer.
 */
export {
  buildCeoSystemPrompt,
  type CeoEmployeeSummary,
  type CeoSystemPromptOptions,
} from './ceoSystemPrompt';

export {
  createCeoTools,
  type CeoTools,
  type CeoToolsOptions,
} from './ceoTools';
