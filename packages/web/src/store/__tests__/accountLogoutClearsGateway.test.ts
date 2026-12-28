/**
 * plan 065 Δ164.2 — 登出必须清掉官方算力的余额缓存。
 *
 * ── 缺陷（先于守卫存在） ──────────────────────────────────────────────────
 *   `officialGatewaySlice` 对 `null` 的处理是**刻意**保留旧值的：
 *     // A null payload means "couldn't read it". Keep whatever we last knew
 *     // rather than blanking the pill — a stale number is more useful …
 *   那个理由对「**网络失败**」成立，对「**没有凭证**」不成立 ——
 *   后者不是「读不到这个账号的额度」，而是「**这个账号根本不存在**」。
 *   登出时那次重取拿回的正是 `null` ⇒ 旧值被永久保留。
 *
 *   而 `officialGatewaySlice` 里**早就有**一个 `clearBalance` reducer，
 *   它被 export 了、在接上调用点之前是**零派发点的死 action** ——
 *   能力写好了、接线漏了，于是登出清理从来没发生过。
 *
 * ── 为什么清理必须落在 `App.tsx` ──────────────────────────────────────────
 *   `OfficialQuotaPill` 只挂在 `SessionPanel`（聊天视图）里。
 *   用户在**设置页**登出（「我的权益」就显示在那儿）时药丸**根本没挂载**，
 *   靠组件监听去清 ⇒ 那条最常见的路径恰好是漏的。
 *   `handleClearAccount` 是**唯一**的登出入口，且 App 根组件**永远挂载**。
 *
 * ── ⚠️ 能力边界：第 2 条是**静态**守卫，不是行为守卫 ────────────────────────
 *   `App.tsx` 有 3000+ 行、依赖 Tauri 运行时与几十个子组件，
 *   **本仓没有任何渲染它的测试**（`src/__tests__/` 只有两个文件，都不碰它）。
 *   ⇒ 渲染它来验这一行，成本远大于收益。
 *   这与 Δ155 的 sidecar `launcher.ts` 同款：那里也是因为
 *   `main()` 在模块加载时无条件执行（导入即启动服务）而只能静态钉。
 *
 *   ⭐⭐ **必须先剥注释再计数**（Δ155 踩过的同一个坑）：
 *   本文件的说明大量提到 `clearBalance` 这个词，若不剥注释，
 *   「函数体里出现过这个名字」会被注释里的名字满足 ⇒ 守卫恒绿、毫无作用。
 *   下面把剥注释做成**独立一步**并对它本身加断言。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import reducer, { clearBalance } from '../officialGatewaySlice';
import type { OfficialGatewayState } from '../officialGatewaySlice';
import { stripSourceComments as stripComments } from '../../test-utils/stripSourceComments';

const withBalance = (): OfficialGatewayState => ({
  balance: {
    available: 1000000,
    nextExpiry: '2026-10-07T08:00:00.000Z',
    dailyCap: 200000,
    dailyUsed: 12345,
    items: [
      {
        title: '上一个账号的赠送算力',
        status: 'active',
        expiresAt: null,
        remaining: { tokens: 1000000 },
        scope: 'global',
      },
    ],
  },
  status: 'ready',
  error: null,
  syncReason: null,
});

describe('Δ164.2 登出清理', () => {
  // ── ① 行为层：clearBalance 真的把三个字段都清掉 ──────────────────────────
  it('clearBalance 清掉 balance / status / error', () => {
    const next = reducer(withBalance(), clearBalance());

    expect(next.balance, '余额没清 —— 上一个账号的算力会继续显示').toBeNull();
    // ⚠️ `status` 必须回到 'idle' 而不是留在 'ready'：
    //   留在 'ready' 的话，UI 会把「没有余额」当成「已就绪、只是数为 0」，
    //   于是走出「算力已用完」那一档 —— 那是**谎报**。
    expect(next.status, 'status 必须是 idle：留在 ready 会让「没有」显示成「用完」').toBe('idle');
    expect(next.error).toBeNull();
  });

  it('反向：只改 balance 而留着 status 会被这条抓住', () => {
    // 这条不是「再测一遍」，而是把上面那条的判据**显式化**：
    // 一个只清 `balance` 的实现（很容易写出来）会让 status 停在 'ready'。
    const next = reducer(withBalance(), clearBalance());
    expect(next.status).not.toBe('ready');
  });

  it('清完之后紧接着取回 null，屏幕上是空的（两条叠加的终态）', () => {
    // 行为层把 Δ164 的两条守卫叠起来看一遍：清 → 重取 null → 仍然是空。
    const cleared = reducer(withBalance(), clearBalance());
    const afterFailedFetch = reducer(cleared, {
      type: 'officialGateway/fetchBalance/fulfilled',
      payload: null,
    } as any);

    expect(afterFailedFetch.balance).toBeNull();
    // 没有旧值可保留 ⇒ 这才是 slice 设计的「读不到」分支
    expect(afterFailedFetch.status).toBe('error');
  });
});

describe('Δ164.2 App.tsx 接线（静态守卫，能力边界见文件头）', () => {
  const APP = join(__dirname, '..', '..', 'App.tsx');
  const src = readFileSync(APP, 'utf8');

  it('① 防空抽：读得到 App.tsx，且能定位到 handleClearAccount', () => {
    expect(src.length, 'App.tsx 读不到或为空 —— 本组守卫就是空转').toBeGreaterThan(1000);
    expect(src).toContain('handleClearAccount');
  });

  it('② 剥注释这一步本身有效（本文件大量提到 clearBalance，正是这个风险）', () => {
    const stripped = stripComments(src);
    // App.tsx 里**注释**提到过 `clearBalance`（我们刚写的那一大段），
    // 所以「剥之前出现、剥之后不出现」必须成立 —— 否则第 ③ 条就是恒绿的。
    const occurrencesBefore = (src.match(/clearBalance/g) || []).length;
    const occurrencesAfter = (stripped.match(/clearBalance/g) || []).length;
    expect(
      occurrencesBefore,
      '前提变了：本文件顶部那段说明已经被移出 App.tsx，'
      + '那么「剥注释」这步就无从验证 —— 请改用别的方式防止空抽',
    ).toBeGreaterThan(occurrencesAfter);
  });

  it('③ handleClearAccount 的函数体里**真的**派发了 clearBalance（剥注释后）', () => {
    const stripped = stripComments(src);
    const start = stripped.indexOf('handleClearAccount = useCallback');
    expect(start, '找不到 handleClearAccount 的定义').toBeGreaterThan(-1);

    // 截到下一个 `}, [` 或 `useCallback` 为止 = 这个回调的函数体
    const bodyStart = stripped.indexOf('{', start);
    const bodyEnd = stripped.indexOf('useCallback', bodyStart);
    const body = stripped.slice(bodyStart, bodyEnd === -1 ? undefined : bodyEnd);

    expect(
      body,
      'handleClearAccount 里没有派发 clearBalance —— 登出后上一个账号的算力'
      + '会一直留在屏幕上（药丸只挂在聊天视图，设置页登出那条最常见的路径是漏的）。'
      + '`clearBalance` 这个 reducer 早就存在，只是没人调用。',
    ).toMatch(/store\.dispatch\(\s*clearBalance\(\)\s*\)/);
  });
});
