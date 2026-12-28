/**
 * Embedding Service
 * Converts text to dense vector representations.
 *
 * v1.0.27 plan 038 P1.1 — thin shell over the unified LLM dispatch
 * (§10 单一机制 / §8 不裸 fetch)。旧的 OpenAI/Ollama/Onnx provider 类、
 * 模块级单例、localStorage `clawdao_embedding_config` 设置面已全部移除：
 * 解析改走 `llmEmbed`（activeModelByCapability['embedding'] → models.json
 * entry，未绑定时回落 'llm' 类目），凭证经 providerAuth/resolveEntryApiKey。
 *
 * 038 之前的 localStorage 旧配置在首次 embed 时做一次性幂等迁移
 * （见 migrateLegacyEmbeddingConfig）。
 */

import type { EmbeddingConfig } from '@clawdao/shared-types';
import { llmEmbed, resolveEmbedTarget, type LlmDispatchContext } from '../llm/dispatch';
import { buildLlmDispatchContext } from '../llm/dispatchContext';
import { loadActiveModelByCapability, saveActiveModelByCapability } from '../llm/storage';

/**
 * Pre-038 settings key — 仅迁移代码读取，任何代码不得再写。
 * 全库唯一字面量出现处（grep 验收见 plan 038 §4.2）。
 */
const LEGACY_EMBEDDING_CONFIG_KEY = 'clawdao_embedding_config';

/** 每 session 只尝试一次迁移（幂等）。 */
let legacyMigrationAttempted = false;

/**
 * 一次性幂等迁移 038 之前的 localStorage embedding 配置。
 *
 * 按 baseUrl 匹配当前 models.json entries；命中则把
 * activeModelByCapability.embedding 合并写回存储（不覆盖其他 capability），
 * 并返回 { entryId, model } 供本次调用立即生效（Redux state 快照尚未包含
 * 迁移结果，下次启动经 loadActiveModelByCapability 生效）。
 *
 * 未命中 / 无旧配置 / 已有 capability 绑定时返回 null。
 */
function migrateLegacyEmbeddingConfig(
  context: LlmDispatchContext,
): { entryId: string; model?: string } | null {
  if (legacyMigrationAttempted) return null;
  legacyMigrationAttempted = true;
  if (context.modelState.activeModelByCapability?.['embedding']) return null;
  try {
    const stored = localStorage.getItem(LEGACY_EMBEDDING_CONFIG_KEY);
    if (!stored) return null;
    const cfg = JSON.parse(stored) as EmbeddingConfig;
    const entry = context.modelState.entries.find(
      (e) =>
        e.enabled &&
        e.baseUrl &&
        cfg.baseUrl &&
        e.baseUrl.replace(/\/$/, '') === cfg.baseUrl.replace(/\/$/, ''),
    );
    if (!entry) return null;
    void (async () => {
      try {
        const record = await loadActiveModelByCapability();
        if (record['embedding']) return; // 与真实选择竞争时不覆盖
        await saveActiveModelByCapability({ ...record, embedding: entry.id });
        console.log(
          '[Embedding] Migrated legacy localStorage config → activeModelByCapability.embedding =',
          entry.id,
        );
      } catch (err) {
        console.warn('[Embedding] legacy config migration persist failed:', err);
      }
    })();
    return { entryId: entry.id, model: cfg.model || undefined };
  } catch {
    return null;
  }
}

/**
 * 当前会被用的 embedding 端点（**不调用模型**，只解析配置）。
 *
 * ⭐ plan 166 W1-4 需要它：向量层要在 UI 上明示「会不会把文件内容上传」，
 * 而这件事**不能**等发完一次 embedding 才知道。
 * 解析复用 `llmDispatch.resolveEmbedTarget`（导出它只是为了不写第二份解析）。
 */
export interface EmbeddingTargetInfo {
  entryId: string;
  name: string;
  baseUrl: string;
  model: string;
  /** 端点是本机（不上传文件内容）还是远程（**会**上传）。 */
  isLocal: boolean;
}

/** 端点是不是本机 —— 决定「文件内容会不会离开这台机器」。 */
export function isLocalEndpoint(baseUrl: string | undefined | null): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '[::1]' ||
      host.startsWith('127.')
    );
  } catch {
    return false; // 解析不了 ⇒ 当远程处理（fail-closed：宁可多提示一次上传）
  }
}

/** 解析当前 embedding 端点；没有可用 entry ⇒ `null`（UI 要显示「向量层不可用」）。 */
export function describeEmbeddingTarget(): EmbeddingTargetInfo | null {
  const context = buildLlmDispatchContext();
  migrateLegacyEmbeddingConfig(context);
  const target = resolveEmbedTarget({}, context);
  if (!target) return null;
  return {
    entryId: target.entry.id,
    name: target.entry.name,
    baseUrl: target.entry.baseUrl ?? '',
    model: target.model,
    isLocal: isLocalEndpoint(target.entry.baseUrl),
  };
}

/**
 * Embed multiple texts in batch via the unified LLM dispatch.
 * Throws a descriptive error when no embedding-capable entry resolves
 * (see noEmbedEntryError in services/llm/dispatch.ts).
 *
 * ⭐ plan 166 W1-4：`embedTexts` 变成它的薄壳 —— 调用方要记「这批向量是哪个模型算的」
 * （写进 `knowledge_chunks.embedding_model`，换模型时靠它把旧向量判成待重建）。
 */
export async function embedTextsWithModel(
  texts: string[],
): Promise<{ vectors: number[][]; model: string; provider: string }> {
  const context = buildLlmDispatchContext();
  const migrated = migrateLegacyEmbeddingConfig(context);
  const { vectors, resolved } = await llmEmbed(
    {
      useCase: 'memory-embed',
      input: texts,
      ...(migrated ? { modelOverride: migrated } : {}),
    },
    context,
  );
  return { vectors, model: resolved.model, provider: resolved.provider };
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  return (await embedTextsWithModel(texts)).vectors;
}

/**
 * Embed a single text.
 */
export async function embedText(text: string): Promise<number[]> {
  const [vector] = await embedTexts([text]);
  return vector;
}
