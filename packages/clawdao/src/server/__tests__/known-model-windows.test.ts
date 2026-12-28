/**
 * known-model-windows.test.ts — v1.0.35
 *
 * 钉住「已知模型上下文窗口真值表」（`server/known-model-windows.ts`）。
 *
 * ## 背景（2026-11-17 真机取证）
 *
 * 同一个 `MiniMax-M3.1-Flash`，在两个地方被报成**两个不同的窗口**：
 *
 * | 口径 | 值 | 来源 |
 * |---|---|---|
 * | sidecar 运行时（`entry.session.model.contextWindow`） | **128,000** | SDK 兜底 `definition.contextWindow ?? 128000` |
 * | 前端药丸（`DEFAULT_FALLBACK_CONTEXT_WINDOW`） | 1,000,000 | 前端「不知道就兜 1M」 |
 *
 * ⇒ 真实占用 136,590 / 窗口 128,000 = **107%（已超窗）**，而药丸显示成「12%」
 * ⇒ **危险信号被掩盖**。
 *
 * ## 根因（不是「配置没填」）
 *
 * `syncModelsJson()` 会从**纯内置目录**按「同 provider + 同 model id」继承
 * `contextWindow`。但实测 `catalog.lookup('minimax-cn', 'MiniMax-M3.1-Flash')`
 * ⇒ **undefined** —— 因为 pi-ai 的内置目录数据文件
 * `node_modules/@earendil-works/pi-ai/dist/providers/data/minimax-cn.json`
 * 里**根本没有这个模型**（只有 M2.7 / M2.7-highspeed / M3）
 * ⇒ 继承必然 miss ⇒ 落 128k 兜底 ⇒ **真值被低估 8 倍**。
 *
 * ⇒ 修法 = 项目内真值表兜底（与 `pi-chat-utils.ts` 的 `VISION_CAPABILITY_PATCH`
 * 同款纪律）⇒ 等上游把 catalog 修对后，本表自动变 no-op。
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  KNOWN_MODEL_WINDOWS,
  lookupBuiltinCatalogTruth,
  lookupKnownModelWindow,
  type BuiltinCatalogLookup,
} from '../known-model-windows';
import { syncModelsJson, type SyncedProvider } from '../pi-runtime';
import { stripComments } from './helpers/strip-comments';

/** 不带内置目录的同步（避免真的去读内置目录）。 */
const NO_CATALOG = {
  lookup: () => undefined,
} as unknown as Parameters<typeof syncModelsJson>[1] extends undefined ? never : any;

/** 仓库根（`packages/clawdao/src/server/__tests__` → 上溯 5 层）。 */
const REPO_ROOT = resolve(import.meta.dir, '../../../../..');
const PI_RUNTIME_SRC = join(REPO_ROOT, 'packages/clawdao/src/server/pi-runtime.ts');
const PI_AI_MINIMAX_CN = join(
  REPO_ROOT,
  'node_modules/@earendil-works/pi-ai/dist/providers/data/minimax-cn.json',
);

describe('known-model-windows · 真值表', () => {
  test('⭐ minimax-cn / MiniMax-M3.1-Flash ⇒ 1,000,000（官方 1M 窗口）', () => {
    const hit = lookupKnownModelWindow('minimax-cn', 'MiniMax-M3.1-Flash');
    expect(hit).toBeDefined();
    expect(hit!.contextWindow).toBe(1_000_000);
  });

  test('⭐ minimax / MiniMax-M3.1-Flash ⇒ 同样命中（provider 是自定义 id，两套都要登记）', () => {
    const hit = lookupKnownModelWindow('minimax', 'MiniMax-M3.1-Flash');
    expect(hit?.contextWindow).toBe(1_000_000);
  });

  test('⭐ 判据是**精确 model id** ⇒ 前缀/后缀都不得命中', () => {
    // ⚠️ 前缀匹配会把 M3.1 误伤成 M2.7 / M3（或反过来）⇒ 拿错窗口
    expect(lookupKnownModelWindow('minimax-cn', 'MiniMax-M3')).toBeUndefined();
    expect(lookupKnownModelWindow('minimax-cn', 'MiniMax-M2.7')).toBeUndefined();
    expect(lookupKnownModelWindow('minimax-cn', 'MiniMax-M3.1-Flash-Turbo')).toBeUndefined();
    expect(lookupKnownModelWindow('minimax-cn', 'MiniMax-M3.1-Flas')).toBeUndefined();
  });

  test('provider 大小写不敏感', () => {
    expect(lookupKnownModelWindow('MINIMAX-CN', 'MiniMax-M3.1-Flash')?.contextWindow).toBe(1_000_000);
  });

  test('⭐ aliyun / deepseek-v4.1-flash-1214 ⇒ 1,000,000（内置目录还没收录的新版）', () => {
    expect(lookupKnownModelWindow('aliyun', 'deepseek-v4.1-flash-1214')?.contextWindow).toBe(1_000_000);
    expect(lookupKnownModelWindow('qwen-token-plan-cn', 'deepseek-v4.1-flash-1214')?.contextWindow).toBe(1_000_000);
    // 精确 id 判据：不许顺带命中别版本
    expect(lookupKnownModelWindow('aliyun', 'deepseek-v4.1-flash-1017')).toBeUndefined();
  });

  test('未知 provider / 空参 ⇒ undefined（不得凭空兜一个值）', () => {
    expect(lookupKnownModelWindow('openai', 'gpt-4o')).toBeUndefined();
    expect(lookupKnownModelWindow('', 'MiniMax-M3.1-Flash')).toBeUndefined();
    expect(lookupKnownModelWindow('minimax-cn', '')).toBeUndefined();
  });

  test('表本身自洽：每条都有 provider + 精确 id + 正数窗口', () => {
    for (const row of KNOWN_MODEL_WINDOWS) {
      expect(row.provider.length).toBeGreaterThan(0);
      expect(row.modelId.length).toBeGreaterThan(0);
      expect(row.contextWindow).toBeGreaterThan(0);
      if (row.maxTokens !== undefined) expect(row.maxTokens).toBeGreaterThan(0);
    }
  });

  test('⭐ 表里不许出现「用前缀登记」的模型 id（那是 `idPrefix` 判据的坑）', () => {
    for (const row of KNOWN_MODEL_WINDOWS) {
      // 精确 id 判据 ⇒ id 里不该带通配/前缀标记
      expect(row.modelId).not.toMatch(/[*%]/);
      expect(row.modelId).not.toMatch(/^prefix:/);
    }
  });
});

describe('known-model-windows · 接线与真机证据', () => {
  test('⭐ `syncModelsJson` 必须真的调用这张表**并把值写进去**（源码级，先剥注释）', () => {
    const src = stripComments(readFileSync(PI_RUNTIME_SRC, 'utf-8'));
    // ⚠️ 判据必须是「**调用点**」而不是「字符串存在」——
    //    否则 `import { lookupKnownModelWindow }` 就能让守卫恒绿（ABAB M3 已证）。
    expect(src).toMatch(/lookupKnownModelWindow\s*\(/);
    // 且查到的值必须真的落到模型定义上（只查不用 = 白查）。
    //
    // ⭐ v1.0.39 / plan 171 D1② —— 窗口解析的**唯一实现**搬到了
    //   `server/context-window.ts::resolveContextWindow()` ⇒ 这里断言的是
    //   「查到的值被交给了解析器，解析结果落到 `def.contextWindow`」。
    expect(src).toMatch(/knownContextWindow:\s*knownTruth\?\.contextWindow/);
    expect(src).toMatch(/def\.contextWindow\s*=\s*resolution\.contextWindow/);
  });

  test('⭐⭐ 端到端：真值表的窗口必须真的落进 `models.json`', async () => {
    // ⭐ 比源码级断言**更强**（测行为，不测源码形状）。
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-known-window-'));
    try {
      await syncModelsJson(
        [
          {
            id: 'minimax-cn',
            baseUrl: 'https://api.minimaxi.com/v1',
            models: [{ id: 'MiniMax-M3.1-Flash' }],
          },
        ] as SyncedProvider[],
        { configHome: dir, catalog: NO_CATALOG },
      );
      const written = JSON.parse(readFileSync(join(dir, 'models.json'), 'utf-8'));
      expect(written.providers['minimax-cn'].models[0].contextWindow).toBe(1_000_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('⭐ 端点别名：aliyun + 同端点 baseUrl 借 qwen-token-plan-cn 目录真值', () => {
    const catalog: BuiltinCatalogLookup = {
      lookup(providerId, modelId) {
        if (providerId === 'qwen-token-plan-cn' && modelId === 'qwen4-max') {
          return { contextWindow: 1_000_000, maxTokens: 262_144 };
        }
        if (providerId === 'aliyun' && modelId === 'direct-hit') {
          return { contextWindow: 262_144 };
        }
        return undefined;
      },
    };
    const baseUrl = 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1';
    expect(lookupBuiltinCatalogTruth(catalog, 'aliyun', 'qwen4-max', baseUrl)?.contextWindow).toBe(1_000_000);
    // ⚠️ 别的 aliyun 端点绝不能借真值（防止 DashScope 之类的模型被错配）
    expect(lookupBuiltinCatalogTruth(catalog, 'aliyun', 'qwen4-max', 'https://dashscope.aliyuncs.com/compatible-mode/v1')).toBeUndefined();
    // 直接命中优先
    expect(lookupBuiltinCatalogTruth(catalog, 'aliyun', 'direct-hit', baseUrl)?.contextWindow).toBe(262_144);
    expect(lookupBuiltinCatalogTruth(catalog, 'aliyun', 'qwen4-max')).toBeUndefined();
  });

  test('⭐⭐ 端到端：aliyun/deepseek-v4.1-flash-1214 落 1M（不再落 SDK 128k）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'clawdao-aliyun-window-'));
    try {
      await syncModelsJson(
        [
          {
            id: 'aliyun',
            baseUrl: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
            category: 'api',
            models: [{ id: 'deepseek-v4.1-flash-1214' }, { id: 'qwen4-max' }],
          },
        ] as SyncedProvider[],
        { configHome: dir, catalog: NO_CATALOG },
      );
      const written = JSON.parse(readFileSync(join(dir, 'models.json'), 'utf-8'));
      const byId = Object.fromEntries(
        written.providers['aliyun'].models.map((m: { id: string }) => [m.id, m]),
      );
      expect(byId['deepseek-v4.1-flash-1214'].contextWindow).toBe(1_000_000);
      expect(byId['deepseek-v4.1-flash-1214'].maxTokens).toBe(384_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('⭐ 上游目录若已收录 MiniMax-M3.1-Flash，窗口必须与真值表**一致**（不许分叉）', () => {
    let raw: string;
    try {
      raw = readFileSync(PI_AI_MINIMAX_CN, 'utf-8');
    } catch {
      // node_modules 不在（fresh checkout / 未安装依赖）⇒ 本条无本地证据，跳过
      return;
    }
    expect(raw).toContain('MiniMax-M');

    // ── 这条判据在 pi-ai 1.10.0 升级时翻过一次面 ──────────────────────────
    // 写它的时候（1.3.0）上游目录里**没有** M3.1 ⇒ 断言的是
    // `not.toContain('MiniMax-M3.1-Flash')` —— 那是「兜底表必要性」的证据。
    //
    // 1.10.0 起上游**已经收录**了它（contextWindow 1,000,000，与本表一致）
    // ⇒ `resolveContextWindow` 的优先级是 builtin → known，表自动变 no-op
    //   （这正是本表设计时写下的「等上游修对后自动 no-op」）。
    //
    // ⚠️ 于是判据改成**双向都成立**的那一条：上游有 ⇒ 窗口必须与表一致。
    //   否则「升级 pi-ai 之后窗口悄悄变了」这件事不会有任何东西变红。
    if (!raw.includes('MiniMax-M3.1-Flash')) {
      // 老版本上游（≤1.3.0）：表仍是唯一真值来源，本条无话可说。
      return;
    }

    const data = JSON.parse(raw) as Record<
      string,
      Record<string, { id?: string; contextWindow?: number }>
    >;
    const entry = Object.values(data)
      .flatMap((byApi) => Object.values(byApi ?? {}))
      .find((m) => m?.id === 'MiniMax-M3.1-Flash');

    // 防空抽：上游「提到了」这个模型却解析不出条目 ⇒ 数据文件结构变了，
    // 下面那条一致性断言会空转（undefined?.contextWindow ⇒ undefined）。
    expect(entry).toBeDefined();
    expect(entry!.contextWindow).toBe(
      lookupKnownModelWindow('minimax-cn', 'MiniMax-M3.1-Flash')!.contextWindow,
    );
  });
});
