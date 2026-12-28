/**
 * 2026-10-18 — 官方算力改名：「DDN 官方算力」→「亿检链官方算力」。
 *
 * ── 这道闸防的是哪一类事故 ──────────────────────────────────────────
 *   改名的人（人或 AI）几乎必然会「顺手」把标识符一起改掉，因为：
 *     · 三个常量紧挨着，全是 `OFFICIAL_GATEWAY_*`；
 *     · `providerIdFromDisplayName` 的存在让人以为显示名**就是** id；
 *     · 而「改显示名」这件事本身对存储毫无影响，**跑一遍应用看不出来**。
 *   但那三个标识符是**存量用户的存量配置**：
 *     · `OFFICIAL_GATEWAY_ENTRY_ID` 是 store.bin 里那条配置的 `id`；
 *     · `OFFICIAL_GATEWAY_PROVIDER_ID` 决定 sidecar 的令牌注入
 *       （`agent-server.ts` 按**严格相等**判 `modelProvider === 'ddn-official'`）。
 *   改掉任意一个 = 所有老用户的官方算力当场失效（且是静默的：
 *   开关读 `activeModelIds.llm === OFFICIAL_GATEWAY_ENTRY_ID`，对不上就显示「已关闭」）。
 *
 *   ⇒ 断言必须**同时**钉住「文案变了」与「标识没变」，缺一半都等于没钉。
 */
import { describe, it, expect } from 'vitest';

import {
  OFFICIAL_GATEWAY_DISPLAY_NAME,
  OFFICIAL_GATEWAY_PROVIDER_ID,
  OFFICIAL_GATEWAY_ENTRY_ID,
  buildOfficialGatewayEntry,
} from '../officialGateway';
import { providerIdFromDisplayName } from '../providerId';

describe('2026-10-18 官方算力改名：只有文案变', () => {
  it('⚠️ 破坏点：显示名 = 亿检链官方算力', () => {
    expect(
      OFFICIAL_GATEWAY_DISPLAY_NAME,
      '所有 picker / 开关 / 弹窗的显示名都取这一个常量，改错了会全仓一起错',
    ).toBe('亿检链官方算力');
  });

  it('⚠️ 破坏点：机器标识一个字节都不能跟着改', () => {
    expect(
      OFFICIAL_GATEWAY_PROVIDER_ID,
      'sidecar 的令牌注入按严格相等判 `modelProvider === \'ddn-official\'`；'
      + '改掉它 ⇒ 所有老用户的官方算力静默失效（开关会显示「已关闭」）',
    ).toBe('ddn-official');

    expect(
      OFFICIAL_GATEWAY_ENTRY_ID,
      '这是 store.bin 里那条存量配置的 `id`，也是总开关 `isOn` 的判据',
    ).toBe('api-llm-ddn-official');
  });

  it('反向自证：这两个标识符里仍然带着 ddn（否则上面两条是恒真的空话）', () => {
    expect(OFFICIAL_GATEWAY_PROVIDER_ID).toContain('ddn');
    expect(OFFICIAL_GATEWAY_ENTRY_ID).toContain('ddn');
  });

  it('条目用的是新显示名，但路由仍走显式 providerId（不靠显示名推导）', () => {
    const entry = buildOfficialGatewayEntry([ 'a' ]);

    expect(entry.name).toBe(OFFICIAL_GATEWAY_DISPLAY_NAME);
    expect(entry.name).toBe('亿检链官方算力');
    // ⭐ 关键：显示名是非 ASCII，推导出来是空串；显式 providerId 是唯一出路。
    expect(entry.providerId).toBe(OFFICIAL_GATEWAY_PROVIDER_ID);
    expect(
      providerIdFromDisplayName(OFFICIAL_GATEWAY_DISPLAY_NAME),
      '显示名推导必须**不能**等于官方 providerId —— 否则本文件钉的'
      + '「靠显式 providerId 逃出去」这件事就不成立了',
    ).not.toBe(OFFICIAL_GATEWAY_PROVIDER_ID);
  });

  it('显示名不得再出现旧口径「DDN」（用户可见文案统一到亿检链）', () => {
    expect(OFFICIAL_GATEWAY_DISPLAY_NAME).not.toContain('DDN');
    expect(OFFICIAL_GATEWAY_DISPLAY_NAME).not.toMatch(/\bddn\b/i);
  });
});
