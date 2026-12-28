/**
 * resolvePinnedModel.test.ts — Plan 037-B 3-path resolution coverage.
 *
 *   path 1: catalog hit (builtin or models.json-synced) — with the
 *           pi-chat.resolveModel override semantics for fallback
 *           api/baseUrl (incl. the non-chat endpoint guard)
 *   path 2: catalog miss + fallback.baseUrl → synthesizeModel()
 *   path 3: neither → actionable "Settings → Models" error
 *
 * Hermetic: HOME / CLAWDAO_HOME are pointed at a temp dir and
 * PI_OFFLINE=1 disables the SDK's network catalog refresh before the
 * ModelRuntime singleton is created (createModelRuntime reads
 * `process.env.PI_OFFLINE === undefined` via ModelRuntime.create).
 *
 * Run with `bun test src/__tests__/resolvePinnedModel.test.ts` from the
 * agent-server root.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { resolvePinnedModel } from '../pi-runtime';

let tmpHome: string;
let savedHome: string | undefined;
let savedClawdaoHome: string | undefined;
let savedPiOffline: string | undefined;

beforeAll(() => {
  savedHome = process.env.HOME;
  savedClawdaoHome = process.env.CLAWDAO_HOME;
  savedPiOffline = process.env.PI_OFFLINE;
  tmpHome = mkdtempSync(join(tmpdir(), 'clawdao-resolve-pin-'));
  process.env.HOME = tmpHome;
  process.env.CLAWDAO_HOME = join(tmpHome, 'ClawDao');
  process.env.PI_OFFLINE = '1';
});

afterAll(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedClawdaoHome === undefined) delete process.env.CLAWDAO_HOME;
  else process.env.CLAWDAO_HOME = savedClawdaoHome;
  if (savedPiOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedPiOffline;
  rmSync(tmpHome, { recursive: true, force: true });
});

describe('resolvePinnedModel — path 1: catalog hit', () => {
  test('builtin minimax-cn/MiniMax-M3 resolves with catalog api (anthropic-messages)', async () => {
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3');
    expect(model.provider).toBe('minimax-cn');
    expect(model.id).toBe('MiniMax-M3');
    expect(model.api).toBe('anthropic-messages');
    expect(model.baseUrl).toBe('https://api.minimaxi.com/anthropic');
    // P0 model-capability regression: MiniMax-M3 must advertise image input
    // so the Pi `read` tool (and `session.prompt({ images })`) treat it as
    // vision-capable instead of emitting "model does not support images".
    expect(model.input).toContain('image');
  });

  test('display-name alias minimax(cn) normalizes to minimax-cn', async () => {
    const model = await resolvePinnedModel('minimax(cn)', 'MiniMax-M3');
    expect(model.provider).toBe('minimax-cn');
    expect(model.api).toBe('anthropic-messages');
  });

  // ── ⚠️ 2026-10-21 修订：这两条用例原来断言的是**混搭**配置 ──────────
  //
  // 原断言：`minimax-cn/MiniMax-M3`（目录真值 = `anthropic-messages` @
  // `https://api.minimaxi.com/anthropic`）被覆盖成
  // `api: openai-completions` / `baseUrl: https://api.minimaxi.com/anthropic`
  // 或 `baseUrl: https://proxy.example.com/v1`。
  //
  // 那是**构造上就跑不通**的组合：
  //   · Anthropic SDK 走 `post('/v1/messages')`（`@anthropic-ai/sdk` 的
  //     `resources/messages/messages.js:36`），`buildURL` 是
  //     `new URL(baseURL + path)`（`client.js:386-391`），**不剥 `/v1`** ⇒
  //     baseUrl `…/v1` 会拼出 `…/v1/v1/messages`。
  //   · OpenAI wire 配 anthropic 端点 ⇒ `…/anthropic/chat/completions`。
  // 两者都是 404（用户实测：`LLM 请求失败: 404 404 page not found`）。
  //
  // ⇒ 现在改用**同族**的漂移值，保住原意图（覆盖要生效 / 漂移要重钉），
  // 另加两条断言「混搭被拒」。
  test('fallback.api overrides the catalog api when different（同族端点）', async () => {
    const model = await resolvePinnedModel('deepseek', 'deepseek-v4-pro', {
      api: 'openai-responses',
    });
    expect(model.api).toBe('openai-responses');
    // Untouched fields keep the catalog values.
    expect(model.baseUrl).toBe('https://api.deepseek.com');
  });

  test('fallback.baseUrl overrides the catalog baseUrl when different（同族代理）', async () => {
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3', {
      baseUrl: 'https://proxy.example.com/anthropic',
    });
    expect(model.baseUrl).toBe('https://proxy.example.com/anthropic');
    expect(model.api).toBe('anthropic-messages');
    // Overrides must never strip the vision capability.
    expect(model.input).toContain('image');
  });

  test('⭐ 混搭的 baseUrl 覆盖被拒（本次 404 的直接修法）', async () => {
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3', {
      baseUrl: 'https://proxy.example.com/v1',
    });
    // 目录端点保留（anthropic 族），不换成 OpenAI 族端点。
    expect(model.baseUrl).toBe('https://api.minimaxi.com/anthropic');
    expect(model.api).toBe('anthropic-messages');
  });

  test('⭐ 混搭的 api 覆盖被拒（openai wire 配 anthropic 端点）', async () => {
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3', {
      api: 'openai-completions',
    });
    expect(model.api).toBe('anthropic-messages');
    expect(model.baseUrl).toBe('https://api.minimaxi.com/anthropic');
  });

  test('non-chat fallback.baseUrl (video_generation) is ignored', async () => {
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3', {
      baseUrl: 'https://api.minimaxi.com/v1/video_generation',
    });
    expect(model.baseUrl).toBe('https://api.minimaxi.com/anthropic');
  });

  test('identical fallback values leave the catalog model untouched', async () => {
    const model = await resolvePinnedModel('minimax-cn', 'MiniMax-M3', {
      api: 'anthropic-messages',
      baseUrl: 'https://api.minimaxi.com/anthropic',
    });
    expect(model.api).toBe('anthropic-messages');
    expect(model.baseUrl).toBe('https://api.minimaxi.com/anthropic');
  });
});

describe('resolvePinnedModel — path 2: fallback synthesis (sync race)', () => {
  test('catalog miss + fallback.baseUrl synthesizes openai-completions by default', async () => {
    const model = await resolvePinnedModel('my-custom', 'my-llm-1', {
      baseUrl: 'http://localhost:11434/v1',
    });
    expect(model.provider).toBe('my-custom');
    expect(model.id).toBe('my-llm-1');
    expect(model.api).toBe('openai-completions');
    expect(model.baseUrl).toBe('http://localhost:11434/v1');
    expect(model.contextWindow).toBe(32_000);
    expect(model.maxTokens).toBe(4_096);
  });

  test('fallback.api is honored in the synthesized model', async () => {
    const model = await resolvePinnedModel('my-custom', 'my-llm-1', {
      api: 'anthropic-messages',
      baseUrl: 'https://api.minimaxi.com/anthropic',
    });
    expect(model.api).toBe('anthropic-messages');
    expect(model.baseUrl).toBe('https://api.minimaxi.com/anthropic');
  });
});

describe('resolvePinnedModel — path 3: hard error', () => {
  test('catalog miss without fallback throws with Settings → Models hint', async () => {
    await expect(resolvePinnedModel('nope', 'nope-model')).rejects.toThrow(
      /Pinned model not found: nope\/nope-model/,
    );
    await expect(resolvePinnedModel('nope', 'nope-model')).rejects.toThrow(
      /Settings → Models/,
    );
  });

  test('fallback.api alone (no baseUrl) cannot synthesize → throws', async () => {
    await expect(
      resolvePinnedModel('nope', 'nope-model', { api: 'anthropic-messages' }),
    ).rejects.toThrow(/Settings → Models/);
  });

  // ⭐⭐⭐ v1.0.39 / plan 186 W3 —— 报错文案**要指对地方**。
  //
  //   真机事故（2026-12-11）：用户的三个员工被首启向导模板钉死在
  //   `anthropic/claude-3-opus` 上 ⇒ 每次派工都撞这一句。
  //   而原文只说「去 Settings → Models 重新选」—— **那里根本改不了**：
  //   这个 pin 存在**员工自己的设置**里（`employees.model_provider/model_name`），
  //   用户照着原文去「设置 → 模型」只会发现「我配得好好的」。
  //
  //   ⇒ 现在的契约：**两个落点都写出来**（旧的 `Settings → Models` 保留不动）。
  test('⭐ 报错文案同时指向「设置 → 模型」与「员工设置」（plan 186 W3）', async () => {
    const err = await resolvePinnedModel('anthropic', 'claude-3-opus').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const text = (err as Error).message;
    // ① 旧落点保留（既有守卫 / 既有截图里都出现过这句话）
    expect(text).toMatch(/Settings → Models/);
    // ② ⭐ 新落点：员工自己的设置（这才是 pin 真正待的地方）
    expect(text).toContain('员工设置');
    expect(text).toContain('运行配置');
    // ③ 「跟随 CEO」是 UI 里那个按钮的原话 ⇒ 用户按图索骥能找到
    expect(text).toContain('跟随 CEO');
  });
});
