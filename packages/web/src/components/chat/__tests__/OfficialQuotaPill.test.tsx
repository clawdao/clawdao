/**
 * OfficialQuotaPill — 余量格式化与显示规则。
 *
 * 重点是 `formatQuota`：数字排版错了不会抛异常，只会让用户对
 * 「我还剩多少」产生误判 —— 而这正是 plan 065 R-2 要防的信任崩塌。
 * 「0.9万」这种读数尤其糟糕：看起来像快没了，其实还剩 9000。
 */
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { createElement } from 'react';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));

import { formatQuota } from '../../../utils/quotaFormat';
import { stripSourceComments } from '../../../test-utils/stripSourceComments';
import { makePillStore, renderPill } from './officialQuotaPillFixtures';

// Δ172：store 夹具抽去 `officialQuotaPillFixtures.ts` ——
//   第二份守卫文件也要一个「balance 可控」的 store，各自抄一份必然漂移。
const makeStore = makePillStore;
const render = renderPill;

describe('formatQuota', () => {
  it('below 10k shows the raw number (no "0.9万" nonsense)', () => {
    expect(formatQuota(0)).toBe('0');
    expect(formatQuota(1)).toBe('1');
    expect(formatQuota(9999)).toBe('9999');
    expect(formatQuota(12345)).toBe('1.2万');
  });

  it('uses 万 with one decimal while the number is small enough for it to matter', () => {
    expect(formatQuota(10_000)).toBe('1.0万');
    expect(formatQuota(12_345)).toBe('1.2万');
    expect(formatQuota(100_500)).toBe('10.1万');
  });

  it('drops the decimal past 100万 — the remainder is noise at that magnitude', () => {
    // 1,005,000 → "101万", not "100.5万": at this scale nobody cares about
    // the last 5,000, and a decimal adds visual noise to a pill.
    expect(formatQuota(1_005_000)).toBe('101万');
    expect(formatQuota(1_234_567)).toBe('123万');
    expect(formatQuota(12_345_678)).toBe('1235万');
  });

  it('switches to 亿 past 100 million', () => {
    expect(formatQuota(100_000_000)).toBe('1.0亿');
    expect(formatQuota(250_000_000)).toBe('2.5亿');
  });

  it('never renders NaN for bad input', () => {
    expect(formatQuota(NaN)).toBe('0');
    expect(formatQuota(-5)).toBe('0');
    expect(formatQuota(Infinity)).toBe('0');
  });
});

describe('OfficialQuotaPill — visibility', () => {
  it('renders nothing when the official gateway is off (no wasted space)', () => {
    const html = render(makeStore({ on: false, balance: { available: 100, nextExpiry: null, dailyCap: null, dailyUsed: null, items: [] } }));
    expect(html).toBe('');
  });

  it('shows the remaining quota when on', () => {
    const html = render(makeStore({
      balance: { available: 1_005_000, nextExpiry: null, dailyCap: null, dailyUsed: null, items: [] },
    }));
    expect(html).toContain('101万');
    expect(html).toContain('算力');
  });

  /* ⚠️ plan 065 Δ167.2：本条**要守的不变式没变**，变的是它举例用的那一句文案。
   *
   *   用例名已经说清了真正要守的东西：「rather than showing a bare 0」——
   *   `available = 0` 时**不许**渲染成一个光秃秃的「0」，
   *   而要说一句**确定的**话（0 是确定的事实，不该是中性的）。
   *
   *   原来断言的是 `'算力已用完'`，而本夹具的 `items` 是**空数组**
   *   ⇒ 按新的归因那属于「用户**从来没有**额度」（赠送还没发 / 已被撤销），
   *   正确文案是「暂无可用算力」；说「用完了」是假话。
   *   「算力已用完」那一档由 `officialQuotaPillExpiryCopy.test.tsx` 单独钉住
   *   —— 那里 `items` 里真的有 `exhausted` / `active` / `expired` 条目。
   */
  it('says a definite phrase rather than showing a bare 0', () => {
    const html = render(makeStore({
      balance: { available: 0, nextExpiry: null, dailyCap: null, dailyUsed: null, items: [] },
    }));
    // 核心不变式：不是裸 0。
    expect(html, '把 0 直接显示出来了 —— 用户分不清「读到 0」与「显示不出数」')
      .not.toMatch(/>\s*0\s*</);
    // 归因（items 为空 = 从来没有额度）。
    expect(html).toContain('暂无可用算力');
    expect(html, '从来没有额度却被说成用完了').not.toContain('算力已用完');
  });

  it('falls back to a neutral label when the balance is unknown — never invents a number', () => {
    const html = render(makeStore({ balance: null }));
    expect(html).toContain('算力');
    expect(html).not.toContain('NaN');
    // Reading failure must not be dressed up as an emergency.
    expect(html).not.toContain('text-red-500');
  });
});

/* ⚠️ plan 065 Δ258：预警区（0.9 ≤ 已用/上限 < 1）从「只变色」改成「**说话**」。
 *
 *   Δ172 修好了「已用满」那一格，却把预警区作为**决定**留了下来：
 *   「只变色、不说话」—— 而药丸存在的意义正是「用之前就告诉他」。
 *   本组把它补上，同时钉住**三条不得越权**的边界。
 */
describe('Δ258 预警区必须说话（且不得越权）', () => {
  const bal = (dailyUsed: number | null, dailyCap: number | null, available = 500_000) => ({
    available, nextExpiry: null, dailyCap, dailyUsed, items: [],
  });

  it('① 承重：90% ≤ 已用/上限 < 1 ⇒ 必须出现预警文案', () => {
    const html = render(makeStore({ balance: bal(95, 100) }));
    expect(html, '接近日上限却一个字都不说 —— 用户只会一路走到 402 才知道')
      .toContain('今日快用完');
    // 同时**保留余量数字**：药丸的第一职责仍是「我还剩多少」
    expect(html, '预警文案不该把余量数字顶掉').toContain('50.0万');
  });

  it('② 不得误报：低于阈值时不出现任何预警字样', () => {
    const html = render(makeStore({ balance: bal(89, 100) }));
    expect(html, '还没到预警线就报警 = 狼来了').not.toContain('快用完');
    expect(html).toContain('算力');
  });

  it('③ 边界：恰好等于 0.9 必须算「已进入预警」（与 §10 单一阈值一致）', () => {
    const html = render(makeStore({ balance: bal(90, 100) }));
    expect(html, '阈值边界没对齐服务端口径').toContain('今日快用完');
  });

  it('④ 不得越权：已用满时**不能**说「快用完」，必须说「已用完」', () => {
    const html = render(makeStore({ balance: bal(100, 100, 500_000) }));
    expect(html, '已经用完了还说「快用完」= 少说了一句，用户以为自己还能发')
      .not.toContain('今日快用完');
    expect(html).toContain('今日算力已用完');
  });

  it('⑤ 配色不回归：「已用满但余额还有」这一档仍须是琥珀（不能退回灰色）', () => {
    // ⚠️ 这条守的是一个**真实踩过的坑**：预警谓词天然带 `ratio < 1`，
    //   而「今日已用完 + 余额 > 0」恰好落在 `ratio ≥ 1` ⇒
    //   若配色也改用那个谓词，这颗「已用完」药丸会变成灰色。
    const html = render(makeStore({ balance: bal(100, 100, 500_000) }));
    expect(html, '「已用完」却显示成中性色 ⇒ 配色谓词被误换成了预警谓词')
      .toContain('text-amber-600');
    expect(html).not.toContain('text-red-500');
  });

  it('⑥ 读不到 ≠ 0：没配日上限（dailyCap 为 null）不得报预警', () => {
    const html = render(makeStore({ balance: bal(0, null) }));
    expect(html, '没配上限 = 没有上限，不是「一点没用」，更不是预警')
      .not.toContain('快用完');
    expect(html).toContain('算力');
  });

  it('⑦ 单一机制：药丸不许自己读 `dailyUsed` / `dailyCap`，必须走 `dailyCapRatio()`', () => {
    // ⭐ §10：配色与文案都要用同一个比例。上一版药丸里是内联算的
    //   `balance.dailyUsed / balance.dailyCap >= 0.9`，本刀加了文案就变成
    //   **同一个除法写两遍** —— 改阈值时必然只改一处（而且两边不会同时红）。
    //
    // ⚠️ 判据是「**裸读字段**」而不是「出现 dailyCap 这个词」：
    //   `dailyCapReached` / `dailyCapRatio` / 那条 import 都合法。
    // ⚠️ 也**必须先剥注释**：`officialGatewayThunks.ts` 里有一段注释正在描述
    //   药丸当年的内联写法，第一版判据把它误报成了「第二处计算」（实测）。
    //   复用仓库里唯一那份剥注释实现（Δ164 收敛），不自己再写一个。
    const fs = require('fs');
    const path = require('path');
    const pill = path.resolve(__dirname, '../OfficialQuotaPill.tsx');
    const src = stripSourceComments(fs.readFileSync(pill, 'utf8'));

    expect(src, '药丸又直接读了 `dailyUsed` —— 比例必须由 dailyCapRatio() 算')
      .not.toMatch(/\bdailyUsed\b/);
    expect(src, '药丸又直接读了 `dailyCap` —— 比例必须由 dailyCapRatio() 算')
      .not.toMatch(/\bdailyCap(?![A-Z])/);
    // 反向自证：判据本身认得出「真的直接读了」——否则上面两条是空转
    const probe = "const r = balance.dailyUsed / balance.dailyCap >= 0.9;";
    expect(probe, '判据自证：连「裸读字段」都认不出，上面两条恒绿').toMatch(/\bdailyUsed\b/);
  });
});
