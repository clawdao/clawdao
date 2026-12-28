/**
 * model-metadata-truth.test.ts — v1.0.33 / plan 072 A1 + A3
 *
 * 钉住「模型目录元数据真值闭环」的三条契约。
 *
 * ## 背景（为什么这条必须有守卫）
 *
 * SDK 的合并语义（`pi-coding-agent/core/provider-composer.js`）是
 * **整条替换**而不是合并：
 *
 * ```js
 * const existingIndex = models.findIndex(m => m.id === definition.id);
 * if (existingIndex >= 0) models[existingIndex] = model;   // ← 替换
 * ```
 *
 * 而 `modelFromJson`（0.80.10 与 1.3.0 逐字一致）恒用兜底值：
 *
 * ```js
 * contextWindow: definition.contextWindow ?? 128000,
 * maxTokens:     definition.maxTokens   ?? 16384,
 * ```
 *
 * ⇒ **只要某个内置模型被写进 models.json，它的目录真值就被抹掉**，
 * 而且**下一轮同步已经找不回来**（runtime 里那份也已经是 128,000 了）。
 *
 * 实测的真值：
 *
 * ```
 * minimax-cn/MiniMax-M3        ctx=1,000,000  max=512,000   ← 会被抹
 * minimax-cn/MiniMax-M3.1-Flash ctx=1,000,000  max=512,000   ← 目录里没有，由真值表补（2026-11-17 起）
 * ```
 *
 * ⚠️ **2026-11-17（v1.0.35）修正**：本文件原先记的是
 * 「`MiniMax-M3.1-Flash ctx=128,000` —— 目录里没有，兜底值**恰好是对的**」。
 * ⇒ 那是**当时没核过真值**的误判：权威来源（MiniMax 官方 API 文档 / 官方 HF
 * 模型卡 / OpenRouter）三方一致确认窗口 = **1,000,000** ⇒ 128k 是**低估 8 倍**，
 * 不是「恰好对」。真机后果：药丸显示「12%（1000k）」而引擎实际已到 **107%**。
 * ⇒ 修法 = `server/known-model-windows.ts` 真值表兜底（见 §② 断言）。
 *
 * ## 三条契约
 *
 *   ① 同 provider + 同 model id ⇒ 从**纯内置目录**继承窗口真值；
 *   ② 同 provider + **不同** id ⇒ 绝不互相继承
 *      （M3.1-Flash 不能继承 M2.7 的 204,800）；
 *      ⚠️ 但可以命中**独立的真值表**（provider + 精确 id）⇒ 拿到权威窗口；
 *   ③ 渲染层**显式给**的值优先于继承。
 */
import { describe, expect, test, beforeEach } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  syncModelsJson,
  type BuiltinModelCatalog,
  type SyncedProvider,
} from '../pi-runtime';

/** 一份假的「纯内置目录」：只认 minimax-cn 下的两个 id。 */
const FAKE_CATALOG: BuiltinModelCatalog = {
  lookup(providerId, modelId) {
    if (providerId !== 'minimax-cn') return undefined;
    // `input` 取 pi-ai 目录里的真值：M3 是多模态，M2.7 目录里写的是纯文本。
    if (modelId === 'MiniMax-M3') {
      return { contextWindow: 1_000_000, maxTokens: 512_000, input: ['text', 'image'] };
    }
    if (modelId === 'MiniMax-M2.7') {
      return { contextWindow: 204_800, maxTokens: 131_072, input: ['text'] };
    }
    return undefined; // MiniMax-M3.1-Flash：目录里没有
  },
};

function readModels(dir: string): Record<string, any> {
  return JSON.parse(readFileSync(join(dir, 'models.json'), 'utf-8'));
}

describe('plan 072 A1 — 同步时补回被抹掉的目录真值', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pi-models-meta-'));
  });

  test('① 同 id ⇒ 继承纯内置目录的 contextWindow / maxTokens', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          models: [{ id: 'MiniMax-M3' }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['minimax-cn'].models[0];
    expect(m.contextWindow).toBe(1_000_000);
    expect(m.maxTokens).toBe(512_000);
  });

  test('② 不同 id ⇒ 不从**目录**继承（不能拿 M2.7 的 204,800 喂给 M3.1-Flash）', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          models: [{ id: 'MiniMax-M3.1-Flash' }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['minimax-cn'].models[0];
    // ⭐⭐ 2026-11-17（v1.0.35）**修正了本条断言的前提**：
    //
    //    原断言是「目录里没有 ⇒ 保持 undefined ⇒ 兜底 128,000 **恰好是对的**」。
    //    ⇒ 但权威来源已确认 `MiniMax-M3.1-Flash` 窗口 = **1,000,000**
    //      （MiniMax 官方 API 文档 / 官方 HF 模型卡 / OpenRouter 三方一致）
    //    ⇒ 128k 兜底不是「恰好对」，是**低估了 8 倍**（真机实测：药丸显示 12%，
    //      引擎实际已到 107% ⇒ 危险信号被掩盖）。
    //
    // ⇒ 现在是**两层**：
    //      ① 目录继承 —— 仍严格按「同 provider + **精确** id」，绝不串味；
    //      ② 已知模型窗口真值表（`server/known-model-windows.ts`）—— 补「目录里没有
    //         但窗口已被权威来源确认」的模型。
    //
    // ⭐ 本条仍守住原意：**绝不拿 M2.7 的 204,800 喂给 M3.1-Flash**。
    expect(m.contextWindow).not.toBe(204_800);
    // 真值表命中 ⇒ 拿到权威窗口（1M），而不是 SDK 的 128k 兜底
    expect(m.contextWindow).toBe(1_000_000);
    expect(m.maxTokens).toBe(512_000);
  });

  test('②-2 目录与真值表**都没有**的 id ⇒ 保持 undefined（不凭空给窗口）', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          models: [{ id: 'Some-Unknown-Model' }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['minimax-cn'].models[0];
    // ⭐ 兜底必须仍然是「**不知道就不知道**」⇒ 不能被真值表连坐
    expect(m.contextWindow).toBeUndefined();
    expect(m.maxTokens).toBeUndefined();
  });

  test('③ 显式值优先于继承', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          models: [{ id: 'MiniMax-M3', contextWindow: 256_000, maxTokens: 32_000 }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['minimax-cn'].models[0];
    expect(m.contextWindow).toBe(256_000);
    expect(m.maxTokens).toBe(32_000);
  });

  test('④ provider 不在目录里 ⇒ 不继承，不报错', async () => {
    await syncModelsJson(
      [
        {
          id: 'ddn-official',
          baseUrl: 'https://limschain.com/api/v1',
          models: [{ id: 'doubao-seed-1-6-251015' }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['ddn-official'].models[0];
    expect(m.id).toBe('doubao-seed-1-6-251015');
    expect(m.contextWindow).toBeUndefined();
  });

  test('⭐ 回归钉：models.json 里必须有真值，否则 SDK 会整条替换内置模型', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          models: [{ id: 'MiniMax-M3' }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    // 断言落盘形态：写进去的必须是「带真值的定义」，不是裸 {id}
    //
    // ⭐ `input` 也在其中 —— 同步**必须显式**写输入模态。留空会被 SDK 的
    //    `modelFromJson`（`definition.input ?? ["text"]`）伪造成纯文本
    //    ⇒ 图片附件被**静默丢弃**（见 pi-chat-utils.resolveSyncedModelInput）。
    const raw = readModels(dir).providers['minimax-cn'].models[0];
    expect(Object.keys(raw).sort()).toEqual([
      'api',
      'contextWindow',
      'id',
      'input',
      'maxTokens',
    ]);
  });

  // ── ⭐ 输入模态（视觉能力）—— 与窗口同一条「不抹掉真值」纪律 ─────────
  //
  // 背景：实测 `~/.clawdao/models.json` 里 `minimax-cn/MiniMax-M4` 同步后
  // **无 `input` 字段** ⇒ SDK 兜底 `['text']` ⇒ 用户附的图片被静默丢弃
  // ⇒ LLM 回复「我看不到图」（模型本身是多模态的）。

  test('⑤ 目录命中 ⇒ 继承真实 input（同步不抹掉视觉能力）', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          models: [{ id: 'MiniMax-M3' }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['minimax-cn'].models[0];
    expect(m.input).toEqual(['text', 'image']);
  });

  test('⑥ 目录声明纯文本 ⇒ 保持纯文本（fail-open 不得连坐已知模型）', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          models: [{ id: 'MiniMax-M2.7' }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['minimax-cn'].models[0];
    expect(m.input).toEqual(['text']);
  });

  test('⑦ 无任何元数据 ⇒ 显式 fail-open ["text","image"]（不臆断「仅文本」）', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          models: [{ id: 'MiniMax-M4' }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['minimax-cn'].models[0];
    // ⭐ 关键：必须**显式**存在 —— `undefined` 会被 SDK 伪造成 `['text']`
    //   ⇒ 静默丢图。判据不看模型名，只看「有没有能力元数据」。
    expect(m.input).toEqual(['text', 'image']);
  });

  test('⑧ ⭐ 回归钉：任何同步落盘的模型都必须显式带 input', async () => {
    await syncModelsJson(
      [
        {
          id: 'ddn-official',
          baseUrl: 'https://limschain.com/api/v1',
          models: [{ id: 'doubao-seed-1-6-251015' }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['ddn-official'].models[0];
    expect(Array.isArray(m.input)).toBe(true);
    expect(m.input).toContain('text');
  });

  // ⭐⭐⭐ 2026-12（批注 #1 / #2）—— **渲染层声明的真值优先**。
  //
  // 现场：用户给 `MiniMax-M4` 勾了「图片理解」（`capabilities` 含
  // `image-understanding`）——那条标签的唯一用途就是「告诉程序这个模型
  // 能理解图片」。它以前只活在渲染层，从没跨过同步边界 ⇒ models.json
  // 没有 `input` ⇒ SDK 伪造成纯文本 ⇒ 图片被静默丢弃。
  //
  // 现在 web 侧 `collectSyncableProviders` 会把它翻成 `models[].input` 推下来，
  // sidecar 这边**必须让声明的真值压过目录**（目录里的是「厂商说的」，
  // 声明是「用户配的且当前真的在用这个模型」）。
  test('⑨ 渲染层声明 input ⇒ 胜出（即使目录说纯文本 / 目录 miss）', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          models: [
            // 目录说纯文本 —— 声明要赢（用户批注 1 的那个场景）。
            { id: 'MiniMax-M2.7', input: ['text', 'image'] },
          ],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['minimax-cn'].models[0];
    expect(m.input).toEqual(['text', 'image']);
  });

  test('⑩ 声明里夹着 SDK 不认的模态 ⇒ 被净化，不得弄挂整份 models.json', async () => {
    await syncModelsJson(
      [
        {
          id: 'minimax-cn',
          baseUrl: 'https://api.minimax.cn/v1',
          // `as` 是为了能塞进 schema 不认的值 —— 模拟旧版 / 手写载荷。
          models: [{ id: 'MiniMax-M4', input: ['text', 'image', 'audio'] as never }],
        } as SyncedProvider,
      ],
      { configHome: dir, catalog: FAKE_CATALOG },
    );
    const m = readModels(dir).providers['minimax-cn'].models[0];
    expect(m.input).toEqual(['text', 'image']);
    // 确认整份文件仍然可解析（校验没被未知值弄挂）。
    expect(Object.keys(readModels(dir).providers)).toContain('minimax-cn');
  });

  test('清理：临时目录', () => {
    rmSync(dir, { recursive: true, force: true });
  });
});
