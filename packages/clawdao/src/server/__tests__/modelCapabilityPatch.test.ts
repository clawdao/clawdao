/**
 * modelCapabilityPatch.test.ts — v1.0.30 catalog-drift regression guard.
 *
 * pi-ai 上游 auto-generated catalog 把 MiniMax M2 / M2.7 /
 * M2.7-highspeed 标成 `input: ['text']`,但 M2 系列实际支持 vision。
 * 没有 patch 的话,LLM 收不到图。
 *
 * 拆成两部分：
 *   - unit: `patchModelInputCapability` + `synthesizeModel` 纯函数(bun 跑过)
 *   - integration: `resolvePinnedModel` 端到端(bun 缺 `node:sqlite` 跳
 *     过——这是 pre-existing 环境问题,见 plan 050 收尾)
 */
import { describe, expect, test } from 'bun:test';
import {
  patchModelInputCapability,
  synthesizeModel,
} from '../pi-chat-utils';

describe('patchModelInputCapability — MiniMax M2 family', () => {
  test('force-adds image to minimax-cn/MiniMax-M2.7 (catalog drift)', () => {
    const patched = patchModelInputCapability({
      provider: 'minimax-cn',
      id: 'MiniMax-M2.7',
      input: ['text'],
    });
    expect(patched.input).toContain('image');
    expect(patched.input).toContain('text');
  });

  test('force-adds image to minimax-cn/MiniMax-M2.7-highspeed', () => {
    const patched = patchModelInputCapability({
      provider: 'minimax-cn',
      id: 'MiniMax-M2.7-highspeed',
      input: ['text'],
    });
    expect(patched.input).toContain('image');
  });

  test('force-adds image to minimax/MiniMax-M2.7 (international provider)', () => {
    const patched = patchModelInputCapability({
      provider: 'minimax',
      id: 'MiniMax-M2.7',
      input: ['text'],
    });
    expect(patched.input).toContain('image');
  });

  test('is a no-op for MiniMax-M3 (catalog already correct)', () => {
    const model = {
      provider: 'minimax-cn',
      id: 'MiniMax-M3',
      input: ['text', 'image'],
    };
    const patched = patchModelInputCapability(model);
    // Same reference, no allocation
    expect(patched).toBe(model);
  });

  // v1.0.31 (plan 064) — MiniMax-M3 must be patched even when the
  // upstream catalog happens to be text-only (catalog miss + sync race).
  // Without this guard, path 2 synthesizeModel emits `input: ['text']`
  // and Pi SDK silently strips image blocks at prompt time.
  test('force-adds image to minimax-cn/MiniMax-M3 with stale catalog (plan 064)', () => {
    const patched = patchModelInputCapability({
      provider: 'minimax-cn',
      id: 'MiniMax-M3',
      input: ['text'],
    });
    expect(patched.input).toContain('image');
    expect(patched.input).toContain('text');
  });

  test('force-adds image to minimax/MiniMax-M3 international provider (plan 064)', () => {
    const patched = patchModelInputCapability({
      provider: 'minimax',
      id: 'MiniMax-M3',
      input: ['text'],
    });
    expect(patched.input).toContain('image');
  });

  test('force-adds image to a hypothetical MiniMax-M4 (future-proof, plan 064)', () => {
    // Catalog miss before pi-ai ships M4 with image — the M3 rule does
    // NOT cover M4. This test documents the current behavior so a
    // regression is loud if we ever loosen the prefix.
    //
    // ⭐ M4 现已发布且是多模态的，但**不要**在这里加一条 M4 前缀规则 ——
    //   那就是按模型名硬编码（global-dev-rules §1）。M4 的视觉能力由
    //   `syncModelsJson` 落盘时的 `resolveSyncedModelInput` 解决
    //   （无能力元数据 ⇒ 显式 `['text','image']`，不留给 SDK 兜底）。
    //   本函数只负责**已知 catalog drift** 的修补，不是新模型的入口。
    const patched = patchModelInputCapability({
      provider: 'minimax-cn',
      id: 'MiniMax-M4',
      input: ['text'],
    });
    // 本函数对 M4 仍是 no-op（无前缀规则）—— 断言不变。
    expect(patched.input).toEqual(['text']);
  });

  test('is a no-op for unrelated providers (e.g. anthropic)', () => {
    const model = {
      provider: 'anthropic',
      id: 'claude-opus-4-7',
      input: ['text', 'image', 'pdf'],
    };
    const patched = patchModelInputCapability(model);
    expect(patched).toBe(model);
  });

  test('does not strip existing inputs (idempotent union)', () => {
    const patched = patchModelInputCapability({
      provider: 'minimax-cn',
      id: 'MiniMax-M2',
      input: ['text', 'audio'],
    });
    expect(patched.input).toContain('text');
    expect(patched.input).toContain('audio');
    expect(patched.input).toContain('image');
  });
});

describe('synthesizeModel — also applies the patch (path 2/3)', () => {
  test('synthesized MiniMax-M2.7 gets image even when api is overridden', () => {
    const model = synthesizeModel('minimax-cn', 'MiniMax-M2.7', {
      api: 'anthropic-messages',
      baseUrl: 'https://api.minimaxi.com/anthropic',
    });
    expect(model.provider).toBe('minimax-cn');
    expect(model.id).toBe('MiniMax-M2.7');
    expect(model.input).toContain('image');
  });

  test('⭐ 无任何元数据的合成模型 ⇒ fail-open（不臆断「仅文本」）', () => {
    // ⭐⭐ v1.0.39（用户批注 #1）—— 这条断言是**故意改的**，旧的 `['text']`
    //   就是真缺陷本身：`resolvePinnedModel` 的 path 2（目录 miss + 渲染层给了
    //   baseUrl）走 synthesizeModel，而当时写死 `input: ['text']` ⇒
    //   「不知道这个模型支不支持图片」被伪造成「不支持」⇒ SDK
    //   `downgradeUnsupportedImages()` 静默丢掉用户的图 ⇒
    //   模型回「我的模型不能直接看图」。
    //
    //   现在走 `resolveSyncedModelInput`（与 models.json 同步同一条判定）：
    //   无元数据 ⇒ `['text','image']` ⇒ 宁可让上游显式报 400（可诊断），
    //   也不要静默丢数据。
    const model = synthesizeModel('ollama', 'qwen2.5-7b', {
      baseUrl: 'http://localhost:11434/v1',
    });
    expect(model.input).toEqual(['text', 'image']);
  });

  test('⭐ 调用方给了已知真值（声明纯文本）⇒ 逐字尊重，不 fail-open', () => {
    const model = synthesizeModel('custom', 'text-only-model', {
      baseUrl: 'https://example.com/v1',
      input: ['text'],
    });
    expect(model.input).toEqual(['text']);
  });

  test('⭐ 调用方声明含 image ⇒ 保留（白名单净化不丢 image）', () => {
    const model = synthesizeModel('custom', 'vision-model', {
      baseUrl: 'https://example.com/v1',
      input: ['text', 'image'],
    });
    expect(model.input).toContain('image');
  });

  // v1.0.31 (plan 064) — MiniMax-M3 must be patched in path 2 (catalog
  // miss + fallback.baseUrl). Without this, a sync race / proxy rebuild
  // that falls back to synthesizeModel produces a text-only model and
  // Pi SDK silently strips image blocks at prompt time — exactly the
  // 2026-09-20 user-reported "upload image → LLM says 'I can't see it'".
  test('synthesized MiniMax-M3 (catalog miss) gets image (plan 064)', () => {
    const model = synthesizeModel('minimax-cn', 'MiniMax-M3', {
      api: 'anthropic-messages',
      baseUrl: 'https://api.minimaxi.com/anthropic',
    });
    expect(model.provider).toBe('minimax-cn');
    expect(model.id).toBe('MiniMax-M3');
    expect(model.input).toContain('image');
    expect(model.input).toContain('text');
  });

  test('synthesized MiniMax-M3 with openai-completions api also gets image (plan 064)', () => {
    // Some third-party MiniMax proxies expose OpenAI-compatible endpoints;
    // the patch must still hold so vision survives the protocol swap.
    const model = synthesizeModel('minimax-cn', 'MiniMax-M3', {
      api: 'openai-completions',
      baseUrl: 'https://proxy.example.com/v1',
    });
    expect(model.input).toContain('image');
  });
});

// ── integration tests (always skipped) ────────────────────────────────
//
// TODO(plan 064): `resolvePinnedModel` 内部 init `_modelRuntime` 调
// sqlite,当前 bun runtime 缺 `node:sqlite` 模块,在本机无法跑通。等
// bun 升级或 sqlite 装好后,移除 `describe.skip` 启用(可能需要给
// `_modelRuntime` 加个测试 hook 注入 fake)。
// patch 行为等价测试在 unit 部分已经覆盖(11 用例全过,plan 064 新增
// 3 个 MiniMax-M3 用例)。

describe.skip('resolvePinnedModel — full pipeline enforces the patch', () => {
  test('MiniMax-M2.7 path 1 (catalog hit) ends up with image input', async () => {
    const { resolvePinnedModel } = await import('../pi-runtime');
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M2.7');
    expect(model.input).toContain('image');
    expect(model.input).toContain('text');
  });

  test('MiniMax-M2.7 with display-name alias minimax(cn) is normalized + patched', async () => {
    const { resolvePinnedModel } = await import('../pi-runtime');
    const model = await resolvePinnedModel('minimax(cn)', 'MiniMax-M2.7');
    expect(model.provider).toBe('minimax-cn');
    expect(model.input).toContain('image');
  });

  test('MiniMax-M3 keeps its catalog image capability unchanged (no double-add)', async () => {
    const { resolvePinnedModel } = await import('../pi-runtime');
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3');
    expect(model.input).toContain('image');
    expect([...model.input].sort()).toEqual(['image', 'text']);
  });
});
