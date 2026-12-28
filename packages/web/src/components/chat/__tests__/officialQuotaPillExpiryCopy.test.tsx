/**
 * plan 065 Δ167.2 —— 「过期」「用完」「从来没有」是三件事，界面必须说得出来。
 *
 * ── 缺陷（先于守卫存在） ──────────────────────────────────────────────────
 *   药丸的文案是：
 *     const label = … : available > 0 ? `${formatQuota(available)} 算力` : '算力已用完';
 *   `available <= 0` 一律渲染成「算力已用完」。而服务端在三种状态下
 *   都发 `available: { tokens: 0 }`：
 *     ① 额度**真的被用完**（有 `status: 'exhausted'` 的条目）
 *     ② 7 天赠送**过期**（有 `status: 'expired'` 的条目）
 *     ③ 用户**从来没有**额度（`items` 为空；比如赠送还没发、或被 revoked）
 *   ⇒ 「过期」与「从来没有」都被说成「用完了」。
 *
 *   ⭐ ② 是 100 万赠送这个产品承诺上最糟的一句话：用户注册后一次都没用过，
 *     7 天后回来看到「算力已用完」⇒ 他会以为自己烧掉了 100 万，于是**去续费**。
 *     而 ③ 同样荒谬：他连额度都没有过。
 *     这与 plan 反复治的病是同一种（Δ47「不许谎报」/ Δ70「不知道不许显示成 0」）
 *     —— 只是这一次的两个状态**都是真值**，被折叠到了一句假话上。
 *
 * ── 为什么服务端那边已经能分开了（Δ167.1）────────────────────────────────
 *   `/v1/balance` 现在带 `includeExpired: true`，`breakdown` 里会带上
 *   `status: 'expired'` 的条目（含「到点但 cron 还没跑到」那个窗口）。
 *   而额度明细的 `STATUS_LABEL`（2026-10-03 起在 `account/QuotaBreakdown.tsx`）
 *   **早就有** `expired: '已到期'` ——
 *   只是在 Δ167 之前，服务端**永远不发**这个状态，那句文案是死的。
 *
 * ── 分档规则（刻意从简，三档互斥） ───────────────────────────────────────
 *   先看有没有 `exhausted` → 「算力已用完」（延续旧文案）
 *   再看有没有 `expired`   → 「额度已过期」
 *   否则（条目为空）        → 「暂无可用算力」
 *
 *   ⭐ 为什么「有耗尽条目」优先于「有过期条目」：两者同时存在时，
 *   用户**确实**用掉了一部分额度，而「续期」是对那部分唯一的补救。
 *   顺序反过来会把一个刚续过期的用户继续说成「过期了」，那是另一种误导。
 *
 * ── 判据只用**服务端给的字段**，不在客户端重算过期 ────────────────────────
 *   本地拿 `expiresAt` 比 `Date.now()` 是**重复发明**：客户端与服务端是两个
 *   独立发版的仓，而时区/时钟/口径都可能不一致（Δ59/Δ77 都栽过这一课）。
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React, { createElement } from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));

import modelReducer from '../../../store/modelSlice';
import employeeReducer from '../../../store/slices/employee.slice';
import officialGatewayReducer, { type OfficialGatewayState } from '../../../store/officialGatewaySlice';
import { OfficialQuotaPill } from '../OfficialQuotaPill';
// Δ170：格式化搬去了 utils/，这里跟着改（顺带钉住新位置）
import { formatQuota } from '../../../utils/quotaFormat';

function stateWith(balance: unknown): OfficialGatewayState {
  return {
    balance: balance as any,
    status: 'ready',
    error: null,
    syncReason: null,
  };
}

function makeStore(balance: unknown) {
  return configureStore({
    reducer: {
      model: modelReducer,
      employee: employeeReducer,
      officialGateway: officialGatewayReducer,
    },
    preloadedState: {
      model: {
        // 开关必须「开着」药丸才渲染
        entries: [],
        activeModelIds: {
          llm: 'api-llm-ddn-official', stt: null, tts: null, vision: null, image: null,
        },
        activeModelByCapability: {},
        validationStatus: {},
      },
      employee: { items: [], loading: false, error: null, activeEmployeeId: null },
      officialGateway: stateWith(balance),
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
}

const OFFICIAL = 'api-llm-ddn-official';

/**
 * ⚠️ 形状提醒：`available` 在**store 里是数字**，不是 `{ tokens: N }` ——
 *   那个对象是**服务端原始响应**，由 `fetchOfficialGatewayBalance` 映射过来。
 *   本文件第一版把对象直接塞进 preloadedState，于是 `available <= 0` 与
 *   `available > 0` 对一个对象**同时为假** ⇒ 全部落进「算力已用完」那一句，
 *   看起来像「缺陷比实际更大」，实际是量具坏了。
 *   （`OfficialBalance.available: number | null` 见 officialGatewayThunks.ts:302）
 */
const quota = (tokens: number) => ({
  available: tokens,
  nextExpiry: null,
  dailyCap: null,
  dailyUsed: null,
  items: [] as any[],
});

function render(balance: unknown) {
  return renderToStaticMarkup(
    createElement(Provider, { store: makeStore(balance) },
      createElement(OfficialQuotaPill, {} as any)),
  );
}

describe('Δ167.2 药丸必须分得开 过期 / 用完 / 从来没有', () => {
  it('前置：药丸在开启状态下确实渲染了（否则下面全是空断言）', () => {
    const html = render(quota(1000));
    expect(html.length, '药丸没渲染出来 —— isOn 的前提变了？').toBeGreaterThan(10);
    expect(html).toContain('1000');
  });

  it('⚠️ 破坏点：有 expired 条目时**不许**说「算力已用完」', () => {
    const html = render({
      ...quota(0),
      // 7 天赠送过期：一条都没用过
      items: [ {
        title: '新用户赠送 100 万算力',
        status: 'expired',
        expiresAt: '2026-09-20T00:00:00.000Z',
        remaining: { tokens: 0 },
        scope: 'global',
      } ],
    });
    expect(
      html,
      '过期额度被说成「算力已用完」—— 用户一次都没用过，'
      + '这句话会让他以为自己烧掉了 100 万并去续费。文案必须说「过期」。',
    ).not.toContain('算力已用完');
    expect(html, '过期就该说「过期」').toContain('过期');
  });

  it('反向：真耗尽时仍然是「算力已用完」（别把旧文案一起改掉）', () => {
    const html = render({
      ...quota(0),
      items: [ {
        title: '算力充值包',
        status: 'exhausted',
        expiresAt: null,
        remaining: { tokens: 0 },
        scope: 'global',
      } ],
    });
    expect(html).toContain('算力已用完');
  });

  it('⚠️ 没有任何条目时**不许**说「算力已用完」（他从来没有额度）', () => {
    const html = render(quota(0));
    expect(
      html,
      'items 为空 = 用户从来没有额度（或已被撤销），说「用完了」是假话。',
    ).not.toContain('算力已用完');
    expect(html, '应该有一句中性的话').toContain('暂无可用算力');
  });

  it('反向：还有余额时不受影响', () => {
    const html = render({
      ...quota(876555),
      items: [ {
        title: '新用户赠送 100 万算力',
        status: 'active',
        expiresAt: '2026-10-20T00:00:00.000Z',
        remaining: { tokens: 876555 },
        scope: 'global',
      } ],
    });
    // ⚠️ 用**真实**的格式化函数，而不是硬编码 '876555'：
    //   `formatQuota` 按 万/亿 折算（876555 → '87.7万'），
    //   硬编码会在改折算规则那天变成一条与本条无关的红。
    expect(html).toContain(formatQuota(876555));
    expect(html).not.toContain('过期');
  });

  it('同时有耗尽与过期：说「用完」（续期是对那部分唯一的补救）', () => {
    const html = render({
      ...quota(0),
      items: [
        { title: '充值包', status: 'exhausted', expiresAt: null, remaining: { tokens: 0 }, scope: 'global' },
        { title: '赠送', status: 'expired', expiresAt: '2026-09-20T00:00:00.000Z', remaining: { tokens: 0 }, scope: 'global' },
      ],
    });
    expect(html, '顺序反了会把刚续期的用户继续说成「过期」').toContain('算力已用完');
  });

  it('⚠️ available 读不到时三态逻辑都不得触发（不许谎报）', () => {
    const html = render({ ...quota(0), available: null });
    expect(html, 'available=null 是「读不到」，绝不能说「用完」或「过期」')
      .not.toContain('算力已用完');
    expect(html).not.toContain('过期');
  });

  it('边界：`available` 为 0 但有 active 条目（刚被并发扣到 0）也按耗尽说', () => {
    // ⭐ 这一格容易被写成「有 active 条目就显示余额」——
    //   而 available=0 才是权威数（账本是唯一真相，D1）。
    const html = render({
      ...quota(0),
      items: [ {
        title: '赠送', status: 'active', expiresAt: null, remaining: { tokens: 0 }, scope: 'global',
      } ],
    });
    expect(html).toContain('算力已用完');
  });

  it('判据只读服务端字段：客户端不拿 expiresAt 自己比时间', () => {
    // 一个 expiresAt 在**未来**、但服务端说 status='expired' 的条目：
    // 若客户端自己比时间会显示成「还有效」，与账本口径矛盾。
    const html = render({
      ...quota(0),
      items: [ {
        title: '赠送', status: 'expired', expiresAt: '2099-01-01T00:00:00.000Z',
        remaining: { tokens: 0 }, scope: 'global',
      } ],
    });
    expect(html, '以服务端 status 为准').toContain('过期');
    expect(html).not.toContain('算力已用完');
  });
});
