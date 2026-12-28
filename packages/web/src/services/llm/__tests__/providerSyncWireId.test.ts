/**
 * plan 065 Δ281 —— 同步给 sidecar 的 provider id 必须与**消费方**用的那个一致。
 *
 * ── 缺陷（先于守卫存在） ────────────────────────────────────────────────
 *   `collectSyncableProviders` 用**显示名**推导 wire provider id：
 *     const providerId = providerIdFromDisplayName(entry.name);
 *   而官方算力条目的显示名是 `DDN 官方算力`。按 `providerId.ts:87-91` 的
 *   规范化链实测：
 *     'DDN 官方算力'
 *       → toLowerCase()        'ddn 官方算力'
 *       → 去 ()                 不变
 *       → \s+ → '-'             'ddn-官方算力'
 *       → 剔除非 [a-z0-9-]      'ddn-'        ← 非 ASCII 的「官方算力」被整个剥掉
 *
 *   而 `officialGateway.ts:40` 明确写了
 *     `/** Stable wire provider id (bypasses display-name mangling). *\/`
 *     export const OFFICIAL_GATEWAY_PROVIDER_ID = 'ddn-official';
 *   ⇒ **注册名是 `ddn-`，消费名是 `ddn-official`**。两者对不上。
 *
 *   后果不是「显示难看」：`resolvePinnedModel(provider, model)` 走
 *   `_modelRuntime.getModel(normalizedProvider, modelName)`，它查的是
 *   **models.json 里注册的名字** ⇒ 员工路每一次都**查不到目录**，
 *   只能掉进 path 2（用 fallback.baseUrl 现合成一个模型）。
 *   也就是说：官方算力在员工 session 上「能用」靠的是合成兜底，
 *   而**目录里根本没有那个 provider** ⇒ 它的 `contextWindow` /
 *   `maxTokens` / `api` 全部取不到真值。
 *
 * ── 为什么这不是「顺手加个特例」 ──────────────────────────────────────────
 *   `catalog.ts:272` 早就写好了同一条规则：「auth.json 的查找**优先**用
 *   显式 `providerId`」。⇒ 本条不是新机制，是把**已有**的优先级
 *   补到同步路径上（§10 单一机制）。
 *
 * ── 反向对照：普通用户条目必须**仍走显示名推导** ──────────────────────────
 *   绝大多数条目没有 `providerId` 字段，它们靠显示名归一（`Kimi Coding`
 *   → `kimi-coding`）。本条若写成「一律优先 `entry.providerId`」之外的
 *   变体、或顺手给它们编一个 id，就会把这条守卫修成另一个缺陷。
 */
import { describe, it, expect } from 'vitest';

import { collectSyncableProviders } from '../providerSync';
import { providerIdFromDisplayName } from '../providerId';
import { OFFICIAL_GATEWAY_DISPLAY_NAME, OFFICIAL_GATEWAY_PROVIDER_ID } from '../officialGateway';
import type { ModelEntry } from '../catalog';

function entry(over: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'e1',
    name: 'Some Provider',
    category: 'api',
    enabled: true,
    models: ['m1'],
    ...over,
  } as ModelEntry;
}

describe('Δ281 同步出去的 provider id 必须是消费方真正在用的那个', () => {
  it('① 防空抽：先证明「显示名推导」确实会产出别的名字（前提自证）', () => {
    // 这条是本守卫的**前提**：如果显示名恰好能推出 `ddn-official`，
    // 下面两条就都是空断言。
    expect(
      providerIdFromDisplayName(OFFICIAL_GATEWAY_DISPLAY_NAME),
      '显示名现在恰好能推出正确 id ⇒ 本守卫要拦的缺陷已不复存在，'
      + '先确认它是不是被别处修掉了，再决定要不要留这条',
    ).not.toBe(OFFICIAL_GATEWAY_PROVIDER_ID);
  });

  it('② 显式 providerId 优先于显示名推导', () => {
    const providers = collectSyncableProviders([
      entry({
        name: OFFICIAL_GATEWAY_DISPLAY_NAME,
        providerId: OFFICIAL_GATEWAY_PROVIDER_ID,
        models: ['gw-model-a'],
      }),
    ]);

    expect(
      providers.map((p) => p.id),
      `同步出去的 id 是 ${JSON.stringify(providers.map((p) => p.id))}，`
      + `而所有消费方（resolvePinnedModel / resolveChatCall / isOfficialGatewayEntry）`
      + `用的是 '${OFFICIAL_GATEWAY_PROVIDER_ID}' ⇒ sidecar 的 models.json 里`
      + '注册的是另一个名字，员工路每次都查不到目录、只能靠合成兜底',
    ).toContain(OFFICIAL_GATEWAY_PROVIDER_ID);
  });

  it('③ 反向：没有 providerId 的普通条目仍按显示名推导（别把守卫修成另一个缺陷）', () => {
    const providers = collectSyncableProviders([
      entry({ name: 'Kimi Coding', models: ['k2'] }),
      entry({ id: 'e2', name: 'My Vendor', models: ['m2'] }),
    ]);
    expect(
      providers.map((p) => p.id).sort(),
      '没有显式 providerId 的条目必须继续走 providerIdFromDisplayName —— '
      + '若这条变红，说明有人把「优先」写成了「一律」，那些条目会被编出假 id',
    ).toEqual(['kimi-coding', 'my-vendor']);
  });

  it('④ 显式 providerId 为空串时**回落到显示名**（空 ≠ 显式）', () => {
    const providers = collectSyncableProviders([
      entry({ name: 'My Vendor', providerId: '', models: ['m3'] }),
    ]);
    expect(
      providers.map((p) => p.id),
      '空串被当成了显式 id ⇒ 该条目被同步成空名字，在 sidecar 侧等于没注册',
    ).toEqual(['my-vendor']);
  });
});
