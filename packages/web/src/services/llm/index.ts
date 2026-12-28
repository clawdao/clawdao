/**
 * LLM Service — barrel（唯一公共出口）
 *
 * 037-C 目录收编后的 LLM 域公共 API：
 *   - chat / streamChat        高层 chat 封装（./chat）
 *   - llmClient / buildRequest sidecar HTTP client（./client）
 *   - callWithAdaptiveRetry    vendor 4xx 自适应重试（./retry）
 *   - catalog                  ModelEntry 目录 + toProviderConfig + validateModel（./catalog）
 *   - resolver                 统一模型解析 fallback 链（./resolver）
 *   - providerAuth             提供商凭证（auth.json 镜像）（./providerAuth）
 *   - storage                  store.bin 持久化（./storage）
 *   - providerId               displayName → wire id（./providerId）
 *   - builtinProviders         pi-ai 内置 provider 静态目录（./builtinProviders）
 *   - chatParams               参数键名 / 合并 / 默认值 / 错误模式（./chatParams）
 *   - providerFactory          ai-sdk 兼容工厂（deprecated，./providerFactory）
 *   - providerSync             models.json 配置桥（./providerSync）
 *   - officialGateway          DDN 官方算力 provider 条目 + /v1/models 目录同步（./officialGateway）
 *
 * 同目录内部 import 不走 barrel（避免循环依赖）；外部模块统一从这里导入。
 */

// ── chat wrappers + client + retry ────────────────────────────────────
export { chat, streamChat } from './chat.js';
export { llmClient, buildRequest, buildRoutedRequest } from './client.js';
export {
  callWithAdaptiveRetry,
  resolveAdaptiveRetryMaxAttempts,
  isTimeoutError,
  LLM_AUTO_RETRY_ENV,
  LLM_MAX_RETRY_ENV,
  DEFAULT_MAX_RETRY_ATTEMPTS,
  MAX_RETRY_ATTEMPTS_LIMIT,
} from './retry.js';
export type { GatewayChatRequest } from './retry.js';

// ── dispatch（Plan 037-A 统一 LLM 调用入口）────────────────────────────
// 注意：./dispatchContext（store 快照装配）故意不经 barrel 导出，
// 避免 barrel 消费者被迫拉入 Redux store 模块图。调用点直接 import。
export { llmComplete, llmEmbed, USE_CASE_DEFAULTS } from './dispatch.js';
export type {
  LlmUseCase,
  LlmDispatchContext,
  LlmDispatchOptions,
  LlmDispatchResult,
  LlmEmbedOptions,
  LlmEmbedResult,
} from './dispatch.js';

// ── catalog / resolver ────────────────────────────────────────────────
export {
  createModelEntry,
  typeToDefaultCapability,
  findBuiltinTemplateByPiId,
  resolveEntryApiKey,
  toProviderConfig,
  validateModel,
} from './catalog.js';
export type {
  ModelEntry,
  ModelType,
  ModelCategory,
  RuntimeMode,
  RemoteModelConfig,
  ProviderConfig,
} from './catalog.js';
export { resolveModelConfig, modelStateFromEntries } from './resolver.js';
export type { ResolvedModelConfig, ResolveModelConfigOptions } from './resolver.js';

// ── ollamaCapabilities（v1.0.34：每模型能力 → 是否可用于对话）─────────
// 「非对话模型不得出现在选择器 / models.json」的**唯一判定实现**。
// 选择器（ModelPickerPopover）与 providerSync 共用，不许各写一份。
export {
  isOllamaFamilyEntry,
  isChatCapableOllamaCapabilities,
  isChatCapableModel,
  chatCapableModelIds,
  filterChatCapableEntries,
  ollamaRootFromBaseUrl,
  fetchOllamaModelCapabilities,
  probeOllamaCapabilities,
  mergeCapabilitiesIntoEntry,
} from './ollamaCapabilities.js';
export type {
  FetchOllamaCapabilitiesOptions,
  OllamaEntryCapabilityProbe,
} from './ollamaCapabilities.js';


// ── officialGateway（DDN 官方算力 provider）────────────────────────────
export {
  OFFICIAL_GATEWAY_ENTRY_ID,
  OFFICIAL_GATEWAY_PROVIDER_ID,
  OFFICIAL_GATEWAY_DISPLAY_NAME,
  buildOfficialGatewayEntry,
  fetchOfficialModels,
  syncOfficialGatewayEntry,
  isOfficialGatewayEntry,
  isOfficialGatewayProviderId,
  resolveOfficialGatewayChatApiKey,
} from './officialGateway.js';
export type { FetchOfficialModelsResult } from './officialGateway.js';

// ── providerAuth（凭证）+ storage（持久化）─────────────────────────────
export {
  initProviderAuth,
  reloadProviderAuth,
  getProviderAuth,
  fetchProviderAuth,
  getProviderApiKey,
  listProviderIds,
  setProviderAuth,
  deleteProviderAuth,
} from './providerAuth.js';
export type { ProviderAuth } from './providerAuth.js';
export {
  loadModels,
  saveModels,
  saveActiveModels,
  saveActiveModelByCapability,
  loadActiveModelByCapability,
} from './storage.js';
export type { PersistedModels } from './storage.js';

// ── providerId / builtinProviders ─────────────────────────────────────
export { providerIdFromDisplayName } from './providerId.js';
export {
  BUILTIN_PROVIDERS,
  BUILTIN_PROVIDERS_BY_ID,
  BUILTIN_PROVIDERS_BY_DISPLAY_NAME,
  PROVIDER_GROUP_LABELS,
  PROVIDER_GROUP_ORDER,
  builtinModelMeta,
} from './builtinProviders.js';
export type { BuiltinProvider } from './builtinProviders.js';

// ── chatParams（键名 / 合并 / 默认值 / 错误模式）───────────────────────
export {
  CHAT_PARAM_KEYS,
  CHAT_PARAM_META,
  getChatParamMeta,
  groupChatParamMeta,
  resolveChatParams,
  CHAT_PARAM_DEFAULTS,
  CHAT_PARAM_ERROR_PATTERNS,
} from './chatParams.js';
export type {
  ChatParamKey,
  ChatParamsMap,
  ChatParamMeta,
  ParamUIKind,
  ParamGroup,
  ChatParamErrorAction,
} from './chatParams.js';

// ── providerFactory（deprecated 兼容层）/ providerSync ────────────────
export { createLLMProvider } from './providerFactory.js';
export {
  collectSyncableProviders,
  syncProvidersToSidecar,
  // v1.0.33 / fix-13 —— 等模型条目加载完再推（启动同步不再推空集）。
  syncProvidersWhenReady,
} from './providerSync.js';
export type { SyncedModel, SyncedProvider } from './providerSync.js';

// ── types ─────────────────────────────────────────────────────────────
export type {
  ChatOptions,
  StreamChatOptions,
  ChatResult,
  ChatMessage,
  ContentPart,
  TextContentPart,
  ImageContentPart,
  ContentBlock,
  LLMToolDefinition,
  LLMToolCall,
  EmbedOptions,
  EmbedResult,
} from './types.js';
// v1.0.30 — onion 真值源 (ContentBlock + 转换函数) 从 contentBlock.ts 直出,
// 调用方可以直接从 barrel 拿而不必再深 import。
export {
  attachmentToContentBlock,
  attachmentsToContentBlocks,
} from './contentBlock.js';
export type {
  TextContentBlock,
  ImageContentBlock,
} from './contentBlock.js';
