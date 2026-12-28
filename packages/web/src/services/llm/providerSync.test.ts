/**
 * providerSync 单元测试（Plan 037-B §3.1 renderer 端）
 *
 * collectSyncableProviders 是纯函数，覆盖：
 *   - category 过滤（api/remote/local 收，cloud 不收；disabled 不收）
 *   - provider id 经 providerIdFromDisplayName 规范化（"MiniMax (CN)" → minimax-cn）
 *   - 同 provider id 多 entry 合并 + models 去重
 *   - entry 上没有的 model 级字段不编造（models 只发 { id }）
 */
import { describe, it, expect } from 'vitest';
import { collectSyncableProviders } from './providerSync';
import type { ModelEntry } from './catalog';

function makeEntry(overrides: Partial<ModelEntry>): ModelEntry {
  return {
    id: 'e-1',
    name: 'Entry',
    type: 'llm',
    category: 'api',
    models: ['m-1'],
    enabled: true,
    ...overrides,
  };
}

describe('collectSyncableProviders', () => {
  it('normalizes builtin display names to canonical pi ids', () => {
    const result = collectSyncableProviders([
      makeEntry({ name: 'MiniMax (CN)', models: ['MiniMax-M3'] }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('minimax-cn');
    expect(result[0].name).toBe('MiniMax (CN)');
    expect(result[0].models).toEqual([{ id: 'MiniMax-M3', contextWindowSource: 'unknown' }]);
  });

  it('collects api/remote/local categories, skips cloud and disabled', () => {
    const result = collectSyncableProviders([
      makeEntry({ id: 'a', name: 'ProvA', category: 'api' }),
      makeEntry({ id: 'r', name: 'ProvR', category: 'remote' }),
      makeEntry({ id: 'l', name: 'ProvL', category: 'local' }),
      makeEntry({ id: 'c', name: 'ProvC', category: 'cloud' }),
      makeEntry({ id: 'd', name: 'ProvD', category: 'api', enabled: false }),
    ]);
    expect(result.map((p) => p.id).sort()).toEqual(['prova', 'provl', 'provr']);
  });

  it('merges entries sharing a provider id and dedups models', () => {
    const result = collectSyncableProviders([
      makeEntry({ id: 'e1', name: 'MiniMax (CN)', models: ['MiniMax-M3', 'm-dup'] }),
      makeEntry({
        id: 'e2',
        name: 'minimax-cn',
        baseUrl: 'https://api.minimaxi.com/anthropic',
        api: 'anthropic-messages',
        models: ['m-dup', 'm-extra'],
      }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('minimax-cn');
    expect(result[0].baseUrl).toBe('https://api.minimaxi.com/anthropic');
    expect(result[0].api).toBe('anthropic-messages');
    expect(result[0].models).toEqual([
      { id: 'MiniMax-M3', contextWindowSource: 'unknown' },
      { id: 'm-dup', contextWindowSource: 'unknown' },
      { id: 'm-extra', contextWindowSource: 'unknown' },
    ]);
  });

  it('does not fabricate model-level fields the entry does not carry', () => {
    const result = collectSyncableProviders([
      makeEntry({ name: 'ProvX', models: ['m-1'], api: 'openai-completions' }),
    ]);
    expect(result[0].api).toBe('openai-completions');
    // ⭐ v1.0.39 / plan 171 D1① —— 没有声明窗口 ⇒ **显式标「不知道」**
    //   （而不是静默丢弃 ⇒ 下游会落 SDK 的 128000 兜底）。
    expect(result[0].models[0]).toEqual({ id: 'm-1', contextWindowSource: 'unknown' });
    expect(Object.keys(result[0].models[0])).toEqual(['id', 'contextWindowSource']);
  });

  // ── v1.0.33 / plan 072 A2 ─────────────────────────────────────────
  //
  // 「不带 modelMeta 时仍然只发裸 {id}」这条不变（不编造）；
  // 带了 modelMeta 才把用户**显式指定**的窗口 / 输出上限带出去。
  //
  // 为什么这条重要：sidecar 的 SDK 合并语义是**整条替换**内置模型
  // （`applyModelsJson`），而替换用的 `modelFromJson` 恒用
  // 128000/16384 兜底 ⇒ 发裸 {id} 会把内置模型的真值抹掉。
  // sidecar 侧 plan 072 A1 另有「按同 id 从纯内置目录继承」的兜底，
  // 这里是**用户显式值**（优先级更高）。
  it('v1.0.33 plan072 A2 — 带出 modelMeta 里显式指定的窗口 / 输出上限', () => {
    const result = collectSyncableProviders([
      makeEntry({
        name: 'MiniMax (CN)',
        models: ['MiniMax-M3', 'MiniMax-M3.1-Flash'],
        modelMeta: {
          'MiniMax-M3': { contextWindow: 1_000_000, maxTokens: 512_000 },
          'MiniMax-M3.1-Flash': { contextWindow: 128_000, maxTokens: 16_384 },
        },
      }),
    ]);
    expect(result[0].models).toEqual([
      { id: 'MiniMax-M3', contextWindow: 1_000_000, maxTokens: 512_000 },
      { id: 'MiniMax-M3.1-Flash', contextWindow: 128_000, maxTokens: 16_384 },
    ]);
  });

  it('v1.0.33 plan072 A2 — 没有 modelMeta 的模型仍然只发裸 {id}（不编造）', () => {
    const result = collectSyncableProviders([
      makeEntry({
        name: 'MiniMax (CN)',
        models: ['MiniMax-M3', 'other'],
        modelMeta: { 'MiniMax-M3': { contextWindow: 1_000_000 } },
      }),
    ]);
    expect(result[0].models).toEqual([
      { id: 'MiniMax-M3', contextWindow: 1_000_000 },
      { id: 'other', contextWindowSource: 'unknown' },
    ]);
  });

  it('v1.0.33 plan072 A2 — 非法 / 0 值不外发', () => {
    const result = collectSyncableProviders([
      makeEntry({
        name: 'ProvX',
        models: ['m-1', 'm-2'],
        modelMeta: {
          'm-1': { contextWindow: 0, maxTokens: -1 },
          'm-2': { contextWindow: Number.NaN, maxTokens: 4096 },
        },
      }),
    ]);
    expect(result[0].models).toEqual([
      { id: 'm-1', contextWindowSource: 'unknown' },
      { id: 'm-2', maxTokens: 4096, contextWindowSource: 'unknown' },
    ]);
  });
});

// ⭐ v1.0.34 —— Ollama 的**非对话模型**（图像生成 / 嵌入）不得被同步进
// `~/.clawdao/models.json`：sidecar 的模型目录是给 `getModel()` 用的，
// 混进去只会让「能解析到」的集合里出现一个聊天必 400 的模型。
// 现场：`x/flux2-klein:latest`（`/api/show` ⇒ capabilities:["image"]）。
describe('G3 collectSyncableProviders — Ollama 非对话模型过滤（v1.0.34）', () => {
  it('capabilities=["image"] 的模型不写进 SyncedProvider.models', () => {
    const result = collectSyncableProviders([
      makeEntry({
        id: 'ollama-entry',
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['llama3', 'x/flux2-klein:latest'],
        modelMeta: {
          'llama3': { capabilities: ['completion', 'tools'] },
          'x/flux2-klein:latest': { capabilities: ['image'] },
        },
      }),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('ollama');
    expect(result[0].models).toEqual([{ id: 'llama3', contextWindowSource: 'unknown' }]);
  });

  it('embedding-only 模型也不写进 models.json', () => {
    const result = collectSyncableProviders([
      makeEntry({
        id: 'ollama-entry',
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['nomic-embed-text', 'qwen3:8b'],
        modelMeta: {
          'nomic-embed-text': { capabilities: ['embedding'] },
          'qwen3:8b': { capabilities: ['completion', 'thinking'] },
        },
      }),
    ]);
    expect(result[0].models).toEqual([{ id: 'qwen3:8b', contextWindowSource: 'unknown' }]);
  });

  it('⚠️ 未知能力 fail-open：没有 modelMeta 的 Ollama 模型照常同步', () => {
    const result = collectSyncableProviders([
      makeEntry({
        id: 'ollama-entry',
        name: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['llama3', 'mystery-model'],
      }),
    ]);
    expect(result[0].models).toEqual([
      { id: 'llama3', contextWindowSource: 'unknown' },
      { id: 'mystery-model', contextWindowSource: 'unknown' },
    ]);
  });

  it('⚠️ 非 Ollama provider 即使 modelMeta 有 image 也不受影响（不误伤）', () => {
    const result = collectSyncableProviders([
      makeEntry({
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        models: ['gpt-4o'],
        modelMeta: { 'gpt-4o': { capabilities: ['image'] } },
      }),
    ]);
    expect(result[0].models).toEqual([{ id: 'gpt-4o', contextWindowSource: 'unknown' }]);
  });
});

// ⭐⭐⭐ v1.0.39 / plan 171 D1① —— **窗口的「不知道」必须被如实标注**。
//
// 取证（plan 171 §1 E1）：渲染层过去一律发裸 `{ id }` ⇒ sidecar 落 SDK 的
// `contextWindow ?? 128000` ⇒ 「不知道」被伪装成「这个模型有 128k」
// ⇒ 本地模型（真实窗口常常只有 32k~64k）发出去才 400（170 §3 永久卡死）。
describe('plan 171 D1① — 窗口来源标记 + provider 类别', () => {
  it('缺窗口 ⇒ 带 `contextWindowSource: "unknown"` 标记', () => {
    const result = collectSyncableProviders([
      makeEntry({ name: 'ProvX', models: ['m-1'] }),
    ]);
    expect(result[0].models[0].contextWindowSource).toBe('unknown');
  });

  it('⭐ 有窗口 ⇒ 载荷**逐字不变**（防「顺手多带字段」改变既有契约）', () => {
    const result = collectSyncableProviders([
      makeEntry({
        name: 'ProvX',
        models: ['m-1'],
        modelMeta: { 'm-1': { contextWindow: 65_536, maxTokens: 8_192 } },
      }),
    ]);
    expect(result[0].models[0]).toEqual({ id: 'm-1', contextWindow: 65_536, maxTokens: 8_192 });
    // ⭐ 有声明时**不许**再带 `unknown` 标记（那是「不知道」的意思）。
    expect(result[0].models[0].contextWindowSource).toBeUndefined();
    expect(Object.keys(result[0].models[0])).toEqual(['id', 'contextWindow', 'maxTokens']);
  });

  it('⭐ provider 带上 `category`（sidecar 据此区分本地 / 远程）', () => {
    const result = collectSyncableProviders([
      makeEntry({ id: 'l', name: 'Ollama', category: 'local', models: ['qwen3:8b'] }),
      makeEntry({ id: 'a', name: 'OpenAI', category: 'api', models: ['gpt-4o'] }),
      makeEntry({ id: 'r', name: 'DeepSeek', category: 'remote', models: ['deepseek-chat'] }),
    ]);
    const byId = new Map(result.map((p) => [p.id, p]));
    expect(byId.get('ollama')?.category).toBe('local');
    expect(byId.get('openai')?.category).toBe('api');
    expect(byId.get('deepseek')?.category).toBe('remote');
  });

  it('⚠️ 同 provider id 的多个条目 ⇒ 类别取**第一条**（先到先得，不漂移）', () => {
    const result = collectSyncableProviders([
      makeEntry({ id: 'e1', name: 'Same', category: 'local', models: ['m1'] }),
      makeEntry({ id: 'e2', name: 'same', category: 'api', models: ['m2'] }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].category).toBe('local');
  });
});

// ⭐⭐⭐ 2026-12（用户批注 #1 / #2）—— **「模型能力标签」必须跨过同步边界**。
//
// 现场（真机 `~/.clawdao/models.json`）：
// ```
// "minimax-cn": { "models": [ { "id": "MiniMax-M4", "api": "openai-completions" } ] }
//                                                        ↑ 没有 input
// ```
// ⇒ SDK `modelFromJson`：`input: (definition.input ?? ["text"])`
// ⇒ SDK `transformMessages` → `downgradeUnsupportedImages()`
// ⇒ 用户附的图被换成 `(image omitted: model does not support images)`
// ⇒ `read` 工具返回 `[Current model does not support images…]`
// ⇒ LLM 回「我看不到图」，然后转头去试 python 视觉脚本。
//
// 而用户明明在模型管理里勾了「图片理解」（`capabilities` 含
// `image-understanding`）—— 这条标签的**唯一用途**就是「告诉程序这个模型
// 能理解图片」，它过去只活在渲染层，从没跨过同步边界。
describe('2026-12 — 能力标签 → 模型输入模态（input）', () => {
  it('⭐ capabilities 含 image-understanding ⇒ 同步带 input: [text, image]', () => {
    const result = collectSyncableProviders([
      makeEntry({
        name: 'MiniMax (CN)',
        models: ['MiniMax-M4'],
        capabilities: ['text-generation', 'image-understanding'],
      }),
    ]);
    expect(result[0].models[0].input).toEqual(['text', 'image']);
  });

  it('⭐ type=vision ⇒ 带 input: [text, image]（与 typeToDefaultCapability 互逆）', () => {
    const result = collectSyncableProviders([
      makeEntry({ name: 'QwenVL', type: 'vision', models: ['qwen-vl-max'] }),
    ]);
    expect(result[0].models[0].input).toEqual(['text', 'image']);
  });

  it('⭐ Ollama /api/show 探测到 vision ⇒ 带 input: [text, image]', () => {
    const result = collectSyncableProviders([
      makeEntry({
        name: 'Ollama',
        category: 'local',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen3-vl:8b'],
        modelMeta: { 'qwen3-vl:8b': { capabilities: ['completion', 'vision'] } },
      }),
    ]);
    expect(result[0].models[0].input).toEqual(['text', 'image']);
  });

  it('⚠️ 没勾图片理解 ⇒ **不带** input（「没勾」≠「不能看图」，交给下游 fail-open）', () => {
    const result = collectSyncableProviders([
      makeEntry({
        name: 'DeepSeek',
        models: ['deepseek-chat'],
        capabilities: ['text-generation'],
      }),
    ]);
    expect(result[0].models[0].input).toBeUndefined();
  });

  it('⚠️ input 只能是 SDK schema 认的值（写未知值会让整份 models.json 校验失败）', () => {
    const result = collectSyncableProviders([
      makeEntry({
        name: 'ProvX',
        type: 'vision',
        models: ['m-1'],
        capabilities: ['image-understanding', 'speech-synthesis'],
      }),
    ]);
    for (const m of result[0].models) {
      for (const v of m.input ?? []) expect(['text', 'image']).toContain(v);
    }
  });
});
