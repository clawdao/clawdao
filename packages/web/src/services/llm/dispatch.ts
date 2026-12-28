/**
 * services/llm/dispatch.ts — Plan 037-A v3（统一 LLM dispatch）
 *
 * 收敛 6 个曾经直 fetch `/chat/completions` / `/embeddings` 的调用点
 * （cron 智能触发 / CEO 拆 DAG / 战略规划 / 主动工具推荐 / 记忆召回
 * embedding / project metadata 生成）到单一入口：
 *
 *   resolveModelConfig('llm', context)  选模型（尊重用户 active LLM，4 步 fallback 全 4 类）
 *     → await initProviderAuth()        （幂等；toProviderConfig 的 apiKey 解析依赖它）
 *     → toProviderConfig(entry)         （含 api 协议字段）
 *     → USE_CASE_DEFAULTS 合并 per-call chatParams
 *     → llmClient.chat / llmClient.embed（chat 内含自适应重试 —— 本模块不再包装第二层）
 *
 * 设计约束（037-A v3 §2 / §7）：
 *   - 参数注入：context = { ceo, employees, modelState }，本模块保持纯函数，
 *     **不 import store**。store 快照组装见 ./dispatchContext.ts（唯一装配点）。
 *   - 无 USE_CASE_CATEGORY 表：'llm' 默认类目已是全 4 类，与不传 options 等价。
 *   - 无 useLlmDispatch hook：无 React 消费者（YAGNI）。
 */

import { modelForEntry, resolveModelConfig } from './resolver';
import { toProviderConfig, type ModelEntry } from './catalog';
import { initProviderAuth } from './providerAuth';
import { llmClient } from './client';
import { providerIdFromDisplayName } from './providerId';
import type { ChatMessage, EmbedResult } from './types';
import type { ModelState } from '../../store/modelSlice';
import type { Employee } from '@clawdao/shared-types';

// ── public types ──────────────────────────────────────────────────────

export type LlmUseCase =
  | 'cron-trigger'    // cron 智能触发
  | 'task-decomp'     // CEO 主动规划拆 DAG
  | 'strategy'        // 战略规划（orchestration StrategyPlanner）
  | 'tool-rec'        // 主动工具推荐
  | 'memory-embed'    // 主动记忆召回（仅 llmEmbed）
  | 'metadata-gen'    // project metadata 生成
  | 'generic';        // 兜底

export interface LlmDispatchContext {
  ceo: Employee | null;
  employees: Employee[];
  modelState: ModelState;
}

export interface LlmDispatchOptions {
  useCase: LlmUseCase;
  prompt: string;
  /**
   * v1.0.30 — onion 收敛。`llmComplete` 的 6 个 use case（cron-trigger /
   * task-decomp / strategy / tool-rec / memory-embed / metadata-gen / generic）
   * 全部是内部 LLM 文本任务,真多模态（image / 文本附件）走 chat 路径
   * (`session.prompt(text, { images })`),不在此处。`attachments` 只保留
   * 文本注入语义,用于把额外的 context（如 cron evaluator 的 health-check
   * 字段）拼到 prompt 后面。
   */
  attachments?: Array<{ kind: 'text'; value: string }>;
  /** 显式指定 entry（默认走 resolveModelConfig 4 步 fallback）。 */
  modelOverride?: { entryId: string };
  chatParams?: Record<string, unknown>;
  /** 默认取 USE_CASE_DEFAULTS[useCase]。 */
  timeoutMs?: number;
}

export interface LlmDispatchResult {
  text: string;
  resolved: { provider: string; model: string; entryId: string };
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
}

export interface LlmEmbedOptions {
  useCase: 'memory-embed' | 'generic';
  input: string[];
  /**
   * 显式指定 entry（默认走 embedding capability 解析，见 resolveEmbedTarget）。
   * `model` 仅在旧配置迁移等需要钉住具体模型 id 的场景使用。
   */
  modelOverride?: { entryId: string; model?: string };
  timeoutMs?: number;
}

export interface LlmEmbedResult {
  vectors: number[][];
  resolved: { provider: string; model: string };
  usage?: EmbedResult['usage'];
}

// ── per-use-case defaults（替代散落在各调用文件里的 hardcode）─────────

export const USE_CASE_DEFAULTS: Record<
  LlmUseCase,
  { timeoutMs: number; maxTokens: number; temperature: number }
> = {
  'cron-trigger': { timeoutMs: 30_000, maxTokens: 256, temperature: 0.3 },
  'task-decomp': { timeoutMs: 60_000, maxTokens: 2048, temperature: 0.5 },
  'strategy': { timeoutMs: 60_000, maxTokens: 4096, temperature: 0.7 },
  'tool-rec': { timeoutMs: 15_000, maxTokens: 512, temperature: 0.3 },
  'memory-embed': { timeoutMs: 30_000, maxTokens: 0, temperature: 0 },
  'metadata-gen': { timeoutMs: 60_000, maxTokens: 400, temperature: 0.3 },
  'generic': { timeoutMs: 60_000, maxTokens: 1024, temperature: 0.7 },
};

// ── internals ─────────────────────────────────────────────────────────

interface ResolvedTarget {
  entry: ModelEntry;
  model: string;
}

/**
 * 选模型：modelOverride 优先（显式 entry），否则走统一 resolver。
 */
function resolveTarget(
  opts: { modelOverride?: { entryId: string; model?: string } },
  context: LlmDispatchContext,
): ResolvedTarget | null {
  if (opts.modelOverride?.entryId) {
    const entry = context.modelState.entries.find(
      (e) => e.id === opts.modelOverride!.entryId && e.enabled,
    );
    if (!entry) return null;
    // ⭐ v1.0.36 —— modelOverride.model 也走统一归属校验，
    //   避免调用方传入的迁移旧 id（如 knowledgeBase/embedding 的 migrated）被钉给 sidecar。
    return {
      entry,
      model: modelForEntry(entry, opts.modelOverride.model),
    };
  }
  const resolved = resolveModelConfig('llm', context);
  return resolved ? { entry: resolved.entry, model: resolved.model } : null;
}

/**
 * v1.0.27 plan 038 P1.1 — embedding capability surface 落地（主 plan §4.4，
 * 由 v1.0.28 提前）：llmEmbed 优先解析 activeModelByCapability['embedding']
 * 绑定的 entry（ModelTab 勾选 embedding capability），
 * 未绑定或绑定 entry 已禁用/删除时回落 'llm' 类目 4 步 fallback。
 */
export function resolveEmbedTarget(
  opts: { modelOverride?: { entryId: string; model?: string } },
  context: LlmDispatchContext,
): ResolvedTarget | null {
  if (opts.modelOverride?.entryId) return resolveTarget(opts, context);
  const boundId = context.modelState.activeModelByCapability?.['embedding'];
  if (boundId) {
    const entry = context.modelState.entries.find((e) => e.id === boundId && e.enabled);
    if (entry) {
      return { entry, model: entry.defaultModel || entry.models[0] || '' };
    }
  }
  return resolveTarget(opts, context);
}

function noEntryError(useCase: LlmUseCase, context: LlmDispatchContext): Error {
  const active = context.modelState.activeModelIds?.llm ?? null;
  return new Error(
    `[llmDispatch] no enabled LLM entry for useCase '${useCase}' ` +
      `(activeModelIds.llm=${active ?? 'null'}, entries=${context.modelState.entries.length})。` +
      `请在 设置 → 模型管理 启用一个 LLM 模型。`,
  );
}

/**
 * llmEmbed 专用的无 entry 错误：同时报告 embedding capability 绑定状态，
 * 并指向**真实存在**的设置面（plan 038 P1.1）。
 *
 * ⚠️ 2026-12-07 / plan 167 N3：原文案让人去「设置 → 知识库」选 Embedding 模型，
 * 但 `SettingsPanel` 从来没有「知识库」页签（`KnowledgeBaseTab.tsx` 只被不可达的
 * `EmbeddingSettingsModal` 渲染，已随 plan 167 W0-4 删除）⇒ **指向一个不存在的 UI**。
 * 现在只指向 `SettingsPanel/index.tsx` 里真实存在的 `模型管理` 页签。
 */
function noEmbedEntryError(useCase: LlmEmbedOptions['useCase'], context: LlmDispatchContext): Error {
  const bound = context.modelState.activeModelByCapability?.['embedding'] ?? null;
  const active = context.modelState.activeModelIds?.llm ?? null;
  return new Error(
    `[llmDispatch] no enabled embedding entry for useCase '${useCase}' ` +
      `(activeModelByCapability.embedding=${bound ?? 'null'}, activeModelIds.llm=${active ?? 'null'})。` +
      `请在 设置 → 模型管理 为 entry 勾选 embedding capability 并启用它，` +
      `或启用一个 LLM 模型作为兜底。`,
  );
}

function buildMessageContent(
  opts: LlmDispatchOptions,
): ChatMessage['content'] {
  // v1.0.30 — onion 收敛后,`attachments` 只剩 text 一种 kind,
  // 直接拼到 prompt 后面保持 string 形态,不再生成 ContentBlock[]。
  // 真多模态（image / 文本附件 / 文件）走 chat 路径 (`session.prompt`),
  // 详见 `services/llm/contentBlock.ts` 顶部洋葱皮契约。
  if (!opts.attachments || opts.attachments.length === 0) return opts.prompt;
  const extra = opts.attachments.map((a) => a.value).join('\n\n');
  return extra ? `${opts.prompt}\n\n${extra}` : opts.prompt;
}

// ── public API ────────────────────────────────────────────────────────

/**
 * 统一 chat 补全入口。流程：resolveModelConfig 选模型 → initProviderAuth
 * → toProviderConfig（含 api 字段）→ USE_CASE_DEFAULTS + per-call
 * chatParams 合并 → llmClient.chat（内含 callWithAdaptiveRetry，**本函数
 * 不再包第二层 retry**；timeoutMs 经 ChatOptions → AbortSignal 生效）。
 */
export async function llmComplete(
  opts: LlmDispatchOptions,
  context: LlmDispatchContext,
): Promise<LlmDispatchResult> {
  const target = resolveTarget(opts, context);
  if (!target) throw noEntryError(opts.useCase, context);

  const defaults = USE_CASE_DEFAULTS[opts.useCase];
  await initProviderAuth();
  const provider = toProviderConfig(target.entry);

  // resolveChatParams（buildRequest 内）合并层级：
  //   entry.chatParams（model 默认，最低）< USE_CASE_DEFAULTS < per-call opts.chatParams（最高）
  const perCall: Record<string, unknown> = {
    temperature: defaults.temperature,
    ...(defaults.maxTokens > 0 ? { max_tokens: defaults.maxTokens } : {}),
    ...(opts.chatParams ?? {}),
  };

  const result = await llmClient.chat({
    provider,
    model: target.model,
    modelEntry: target.entry,
    messages: [{ role: 'user', content: buildMessageContent(opts) }],
    chatParams: perCall,
    timeoutMs: opts.timeoutMs ?? defaults.timeoutMs,
  });

  return {
    text: result.text,
    resolved: {
      provider: providerIdFromDisplayName(target.entry.name) || provider.id,
      model: target.model,
      entryId: target.entry.id,
    },
    usage: result.usage,
  };
}

/**
 * 统一 embedding 入口。选模型走 resolveEmbedTarget（embedding capability
 * 绑定优先，'llm' 类目兜底），凭证解析与 llmComplete 同路径
 * （initProviderAuth → toProviderConfig → resolveEntryApiKey），模型 id
 * 来自 resolved entry（禁止硬编码如 text-embedding-3-small）。
 */
export async function llmEmbed(
  opts: LlmEmbedOptions,
  context: LlmDispatchContext,
): Promise<LlmEmbedResult> {
  const target = resolveEmbedTarget(opts, context);
  if (!target) throw noEmbedEntryError(opts.useCase, context);

  await initProviderAuth();
  const result = await llmClient.embed({
    provider: toProviderConfig(target.entry),
    model: target.model,
    input: opts.input,
    timeoutMs: opts.timeoutMs ?? USE_CASE_DEFAULTS[opts.useCase].timeoutMs,
  });

  return {
    vectors: result.vectors,
    resolved: {
      provider: providerIdFromDisplayName(target.entry.name),
      model: target.model,
    },
    usage: result.usage,
  };
}
