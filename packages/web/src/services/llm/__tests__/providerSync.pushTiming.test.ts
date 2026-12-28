/**
 * providerSync 的「什么时候可以推」守卫（v1.0.33 / fix-13）。
 *
 * ── 缺陷（用户实测）─────────────────────────────────────────────────────
 *   「这里的配置，每次都是要用户点开这个页面，之后，回到老板窗口，
 *     才能正确请求到设置的大模型，不然就是 404 错误。」
 *
 * 本机日志（2026-10-21）把因果链钉死了：
 *
 *   15:23:26  POST /api/providers/sync {'providers': 0}   ← 冷启动推了**空集**
 *   15:37:52  LLM 请求失败: 404 404 page not found
 *   15:38:06  POST /api/providers/sync {'providers': 2}   ← 打开「模型管理」页
 *   15:38:12  ✅ promptEmployee returned success
 *
 * 冷启动那一推之所以是空的：`App.tsx` 在 sidecar 就绪后同步 provider，
 * 而 `loadModelsThunk` 是 fire-and-forget ⇒ 那一刻 `entries` 还没加载完。
 * 空集推给 sidecar ⇒ sidecar 的 `syncModelsJson` 把 models.json 里
 * **已同步的 provider 全删了** ⇒ 用户自己配的端点/协议从目录里消失。
 *
 * ⇒ 守卫钉两件事：
 *   ① **条目还没加载完（`loaded === false`）时不推** —— 推空集=抹目录。
 *   ② **加载完之后照常推** —— 配置不再依赖「打开模型管理页」。
 *
 * Run with: yarn vitest run src/services/llm/__tests__/providerSync.pushTiming.test.ts
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const fetchWithAuth = vi.fn();
let gatewayStatus: { status: string } | null = { status: 'running' };

vi.mock('../../http/gatewayService', () => ({
  getGatewayStatus: vi.fn(async () => gatewayStatus),
  fetchWithAuth: (...args: any[]) => fetchWithAuth(...args),
}));

import { syncProvidersToSidecar, syncProvidersWhenReady } from '../providerSync';
import type { ModelEntry } from '../catalog';

function entry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'e-1',
    name: 'minimax-cn',
    type: 'llm',
    category: 'api',
    models: ['MiniMax-M3.1-Flash'],
    enabled: true,
    ...overrides,
  } as ModelEntry;
}

beforeEach(() => {
  fetchWithAuth.mockReset();
  fetchWithAuth.mockResolvedValue({ ok: true, status: 200 });
  gatewayStatus = { status: 'running' };
});

describe('syncProvidersToSidecar — 推的时机', () => {
  it('⚠️ 破坏点：条目**还没加载完**时不得推（空集会把 sidecar 的目录抹掉）', async () => {
    await syncProvidersToSidecar([], { loaded: false });
    expect(
      fetchWithAuth,
      '空集推送 ⇒ sidecar 删掉 models.json 里已同步的 provider ⇒ 用户配的端点/协议丢失',
    ).not.toHaveBeenCalled();
  });

  it('加载完之后**照常推**（哪怕集合是空的 —— 那才是「用户真的清空了」）', async () => {
    await syncProvidersToSidecar([], { loaded: true });
    expect(fetchWithAuth).toHaveBeenCalledTimes(1);
    const [path, init] = fetchWithAuth.mock.calls[0] as any[];
    expect(path).toBe('/api/providers/sync');
    expect(JSON.parse(init.body).providers).toEqual([]);
  });

  it('sidecar 没起来时不推（沿用既有守卫，不刷 404）', async () => {
    gatewayStatus = { status: 'stopped' };
    await syncProvidersToSidecar([entry()], { loaded: true });
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });
});

describe('syncProvidersWhenReady — 等条目加载完再推（不依赖「打开模型管理页」）', () => {
  it('⚠️ 破坏点：loaded 还是 false 时不得推；变成 true 之后必须推一次', async () => {
    let state = { entries: [] as ModelEntry[], loaded: false };
    const done = syncProvidersWhenReady(() => state, 5_000);

    // 等一拍，让轮询先跑起来
    await new Promise((r) => setTimeout(r, 300));
    expect(fetchWithAuth, '还没加载完就推 = 抹目录').not.toHaveBeenCalled();

    // 模拟 loadModelsThunk 落地
    state = { entries: [entry()], loaded: true };
    await done;

    expect(fetchWithAuth).toHaveBeenCalledTimes(1);
    const [, init] = fetchWithAuth.mock.calls[0] as any[];
    const providers = JSON.parse(init.body).providers;
    expect(providers.map((p: any) => p.id)).toEqual(['minimax-cn']);
  });

  it('超时也不推空集（loaded 仍为 false ⇒ 宁可不同步，也不要抹目录）', async () => {
    await syncProvidersWhenReady(() => ({ entries: [], loaded: false }), 300);
    expect(fetchWithAuth).not.toHaveBeenCalled();
  });
});
