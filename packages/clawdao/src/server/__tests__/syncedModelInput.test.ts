/**
 * syncedModelInput.test.ts —— 同步落盘的输入模态（视觉能力）判定。
 *
 * ## 为什么这条必须有守卫
 *
 * SDK 的 `modelFromJson`（`pi-coding-agent/core/provider-composer.js`）
 * 对未声明的输入模态**兜底成纯文本**：
 *
 * ```js
 * input: (definition.input ?? ["text"]),
 * ```
 *
 * 而 `syncModelsJson` 过去写 models.json 时**从不带 `input`** ⇒
 * 「不知道支不支持图片」被伪造成「不支持图片」⇒ SDK **静默丢弃**用户
 * 附的图片 ⇒ LLM 回复「我看不到图」（模型本身是多模态的）。
 *
 * 实测（2026-12 本机）：`minimax-cn/MiniMax-M4` 同步后无 `input` 字段
 * ⇒ 落进这条路径。
 *
 * ## 判据（全部来自真实能力元数据，**零模型名硬编码**）
 *
 *   ⓪ **渲染层声明的真值**（`models[].input`，由 web 侧 `providerSync` 从
 *      「模型能力标签」翻译而来）⇒ **最高优先级** —— 用户亲手勾的「图片理解」
 *      比任何目录都可信；
 *   ① 内置目录有真值（同 provider + 精确 id）⇒ 继承，绝不抹掉；
 *   ② 内置目录声明纯文本 ⇒ 保持纯文本（fail-open 不得连坐已知模型）；
 *   ③ **没有任何元数据** ⇒ 显式 fail-open `['text','image']`
 *      ——「不知道」≠「不支持」；
 *   ④ 只放行 SDK schema 认的模态（写进未知值会让**整份** models.json
 *      校验失败 ⇒ 所有 provider 一起消失）。
 */
import { describe, expect, test } from 'bun:test';
import { resolveSyncedModelInput } from '../pi-chat-utils';

describe('resolveSyncedModelInput —— 输入模态判定', () => {
  // ⭐⭐⭐ 2026-12（批注 #1 / #2）—— 渲染层声明的真值优先。
  //
  // 现场：用户给 `MiniMax-M4` 勾了「图片理解」（`capabilities` 含
  // `image-understanding`），但那条标签从前只活在渲染层 ⇒ models.json 里
  // 没有 `input` ⇒ SDK `input ?? ["text"]` ⇒ 图片被静默丢弃。
  // 现在标签会被翻译成 `input` 一并推下来 ⇒ **必须压过目录真值**
  // （目录里的是「厂商说的」，标签是「用户配的且当前真的在用这个模型」）。
  test('⓪ 渲染层声明含 image ⇒ 胜出（即使目录说纯文本）', () => {
    const r = resolveSyncedModelInput({
      declaredInput: ['text', 'image'],
      builtinInput: ['text'],
    });
    expect(r.input).toEqual(['text', 'image']);
    expect(r.source).toBe('declared');
  });

  test('⓪-2 渲染层声明为空 ⇒ 不算声明（回落目录）', () => {
    const r = resolveSyncedModelInput({ declaredInput: [], builtinInput: ['text', 'image'] });
    expect(r.source).toBe('builtin');
    expect(r.input).toEqual(['text', 'image']);
  });

  test('⓪-3 渲染层声明的未知模态被白名单净化', () => {
    const r = resolveSyncedModelInput({ declaredInput: ['text', 'image', 'audio'] });
    expect(r.input).toEqual(['text', 'image']);
    expect(r.source).toBe('declared');
  });

  test('⓪-4 声明只有 image ⇒ 补上 text', () => {
    expect(resolveSyncedModelInput({ declaredInput: ['image'] }).input).toEqual(['text', 'image']);
  });

  test('① 目录真值含 image ⇒ 继承（同步不抹掉视觉能力）', () => {
    const r = resolveSyncedModelInput({ builtinInput: ['text', 'image'] });
    expect(r.input).toEqual(['text', 'image']);
    expect(r.source).toBe('builtin');
  });

  test('② 目录真值是纯文本 ⇒ 保持纯文本（不 fail-open）', () => {
    const r = resolveSyncedModelInput({ builtinInput: ['text'] });
    expect(r.input).toEqual(['text']);
    expect(r.source).toBe('builtin');
  });

  test('③ 无任何元数据 ⇒ 显式 fail-open（不臆断「仅文本」）', () => {
    const r = resolveSyncedModelInput({});
    expect(r.input).toEqual(['text', 'image']);
    expect(r.source).toBe('unknown-fail-open');
  });

  test('③-2 元数据是空数组 ⇒ 同样按「无元数据」fail-open', () => {
    const r = resolveSyncedModelInput({ builtinInput: [] });
    expect(r.input).toEqual(['text', 'image']);
    expect(r.source).toBe('unknown-fail-open');
  });

  test('④ 只放行 SDK schema 认的模态（未知值不得写进 models.json）', () => {
    // ⚠️ 若把 'audio' 写进去，`ModelConfig.load` 的 typebox 整体校验会失败
    //    ⇒ **整份 models.json 作废** ⇒ 所有 provider 一起消失。
    const r = resolveSyncedModelInput({ builtinInput: ['text', 'image', 'audio'] });
    expect(r.input).toEqual(['text', 'image']);
    expect(r.source).toBe('builtin');
  });

  test('④-2 目录只声明未知模态 ⇒ 不含 image，保持纯文本（不凭空给视觉）', () => {
    const r = resolveSyncedModelInput({ builtinInput: ['audio'] });
    expect(r.input).toEqual(['text']);
    expect(r.source).toBe('builtin');
  });

  test('⑤ 目录只声明 image ⇒ 补上 text（对话模型的前提）', () => {
    const r = resolveSyncedModelInput({ builtinInput: ['image'] });
    expect(r.input).toEqual(['text', 'image']);
    expect(r.source).toBe('builtin');
  });

  test('⭐ 回归钉：任何情况下 input 都必须显式给出（绝不留给 SDK 兜底）', () => {
    for (const truth of [{}, { builtinInput: undefined }, { builtinInput: [] }]) {
      const r = resolveSyncedModelInput(truth);
      expect(Array.isArray(r.input)).toBe(true);
      expect(r.input.length).toBeGreaterThan(0);
      expect(r.input).toContain('text');
    }
  });

  test('⭐ 回归钉：返回值只含 SDK 允许的模态值', () => {
    const allowed = new Set(['text', 'image']);
    const samples = [
      {},
      { builtinInput: ['text'] },
      { builtinInput: ['text', 'image'] },
      { builtinInput: ['image'] },
      { builtinInput: ['text', 'image', 'pdf', 'audio'] },
      { builtinInput: [] },
    ];
    for (const truth of samples) {
      for (const m of resolveSyncedModelInput(truth).input) {
        expect(allowed.has(m)).toBe(true);
      }
    }
  });
});
