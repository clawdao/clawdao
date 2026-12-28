/**
 * plan 065 Δ70（消费方）：`available === null`（读不到）在**三个界面**都不得
 * 被渲染成「算力已用完」/ 红色 / 「0」。
 *
 * 为什么数据层那几条不够：pill 的三档设计意图（读不到 → 中性）
 * 写在组件里，但**判据**取自数据层的值。数据层一旦把 null 压成 0，
 * 组件再正确也会显示红色。所以这里钉的是**最终渲染结果**。
 *
 * 反向同样重要：真正的 0 **必须**继续显示「算力已用完」——
 * 否则这次修复就变成了「额度用完也不再提示」，那是更糟的回归。
 */
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { createElement } from 'react';

vi.mock('../../../services/tauri', () => ({ invoke: vi.fn() }));
let mockLoggedIn = true;
vi.mock('../../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));

vi.mock('../../../hooks/useDdnHubAccountSession', () => ({
  useDdnHubAccountSession: () => ({
    session: mockLoggedIn ? { displayName: 'Tester' } : null,
    loggedIn: mockLoggedIn,
    loading: false,
    login: vi.fn(),
    refresh: vi.fn(),
  }),
}));

import { OfficialQuotaPill } from '../OfficialQuotaPill';
import { OfficialGatewaySwitch } from '../../model-management/OfficialGatewaySwitch';
import modelReducer from '../../../store/modelSlice';
import employeeReducer from '../../../store/slices/employee.slice';
import officialGatewayReducer from '../../../store/officialGatewaySlice';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../../services/llm';

const RED = 'text-red-500';

function pillStore(balance: any) {
  return configureStore({
    reducer: { model: modelReducer, officialGateway: officialGatewayReducer, employee: employeeReducer },
    preloadedState: {
      model: {
        entries: [ { id: OFFICIAL_GATEWAY_ENTRY_ID, capability: 'llm', name: 'DDN 官方算力' } ],
        activeModelIds: { llm: OFFICIAL_GATEWAY_ENTRY_ID, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
      officialGateway: { balance, status: 'ready', error: null, syncReason: null },
      employee: { items: [] },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
}

const renderPill = (balance: any) =>
  renderToStaticMarkup(createElement(Provider, { store: pillStore(balance) }, createElement(OfficialQuotaPill, {})));

function withAvailable(available: number | null) {
  return { available, nextExpiry: null, dailyCap: null, dailyUsed: null, items: [] };
}

describe('Δ70 OfficialQuotaPill：「读不到」不许显示成「算力已用完」', () => {
  it('⚠️ 破坏点：available=null → 中性标签 + 绝不用红色', () => {
    const html = renderPill(withAvailable(null));
    expect(html, '读不到时说了「算力已用完」').not.toContain('算力已用完');
    expect(html, '读不到时用了红色，制造虚假紧迫感').not.toContain(RED);
    // 中性兜底标签（与「还没取到」那一档用的是同一句，不新造文案）
    expect(html).toContain('算力');
  });

  /* ⚠️ plan 065 Δ167.2：本条断言的**不变式没变**，变的是它举例用的那一句文案。
   *
   *   原来：`expect(html).toContain('算力已用完')`，而 `withAvailable(0)` 的
   *   `items` 是**空数组** ⇒ 按新的三档规则那属于「用户**从来没有**额度」
   *   （赠送还没发 / 已被 revoked），正确文案是「暂无可用算力」。
   *
   *   本条真正要守的是 Δ70 的不变式，两条都原样保留：
   *     ① 「真的是 0」必须与「读不到」**长得不一样**（不许退化成中性占位）
   *     ② 它仍然用**红色**（0 是确定的事实，不该是中性的）
   *   而「算力已用完」那一档由 `officialQuotaPillExpiryCopy.test.tsx` 单独钉住
   *   —— 那里 `items` 里真的有 `exhausted` / `active` 条目。
   */
  it('⚠️ 破坏点：反向 —— 真的是 0 时必须仍显示**确定的**话且用红色', () => {
    const html = renderPill(withAvailable(0));
    expect(
      html,
      '真的是 0 却退化成中性占位 —— 用户会以为没读到，而真相是「确实没有」'
      + '（Δ70 的不变式，不是文案问题）',
    ).not.toContain('正在读取');
    expect(html, '额度用完却不提示了 —— 这是比原缺陷更糟的回归').toContain(RED);
    expect(html, 'items 为空 = 从来没有额度，说「用完了」是假话（Δ167.2）')
      .toContain('暂无可用算力');
  });

  it('⚠️ 破坏点：有余额时照常显示数字', () => {
    const html = renderPill(withAvailable(1_005_000));
    expect(html).toContain('101万');
    expect(html).not.toContain('算力已用完');
  });
});

describe('Δ70 OfficialGatewaySwitch：读不到时不许崩、不许显示 0', () => {
  it('⚠️ 破坏点：available=null 渲染成「—」而不是抛 TypeError 或显示 0', () => {
    // 修复前是 `balance.available.toLocaleString('zh-CN')`，
    // null 会在渲染期直接抛 `Cannot read properties of null`。
    let html = '';
    expect(() => { html = renderToStaticMarkup(
      createElement(Provider, { store: pillStore(withAvailable(null)) },
        createElement(OfficialGatewaySwitch, {} as any)),
    ); }).not.toThrow();
    expect(html).toContain('—');
  });
});

/**
 * plan 065 Δ78：`dailyUsed` 是**第三条**「读不到」路径。
 *
 * 为什么单独写：Δ70 修了 `available`、Δ71 修了 `usage.tokens`，
 * 两处都把「null」显式接进了三档；但 `dailyUsed` 留着
 * `balance.dailyUsed?.toLocaleString('zh-CN') ?? 0` —— 同一个 balance 对象上，
 * 一个字段会判 null、另一个字段不会。这不是「第三处独立缺陷」，
 * 是**同一个铁律被漏下一格**（Δ77 揭示的「修了 X 就以为这类问题解决了」）。
 *
 * ⚠️ 当前服务端**产不出**「cap 有值 + used 为 null」（两者同出 `daily` 同一个对象）。
 *   所以这组用例钉的是**类型上可达的分支**，不是当前活缺陷：
 *   守的是「将来服务端一旦出现部分失败，UI 不会悄悄改成谎报」。
 *   破坏点是把 `== null ? '—' :` 换回 `?? 0` —— 那正是缺陷版本本身。
 */
describe('Δ78 dailyUsed：读不到时是「—」，真 0 仍显示 0', () => {
  const withDaily = (dailyUsed: number | null, dailyCap: number | null = 200_000) => ({
    available: 876_555, nextExpiry: null, dailyCap, dailyUsed, items: [],
  });
  const renderSwitch = (balance: any) => renderToStaticMarkup(
    createElement(Provider, { store: pillStore(balance) }, createElement(OfficialGatewaySwitch, {} as any)),
  );

  it('⚠️ 破坏点：dailyUsed=null → 显示「—」，绝不含「今日 0」', () => {
    const html = renderSwitch(withDaily(null));
    expect(html, '把「读不到今日已用」说成了「今天用了 0」').not.toContain('今日 0');
    expect(html, '缺少中性占位，用户以为读到了').toContain('—');
  });

  it('⚠️ 破坏点：反向 —— 真的是 0 时必须仍然显示 0（不能一并显示「—」）', () => {
    // 与 available 同样的反向守卫：把 null 一律显示成「—」是另一种谎报，
    // 那会让「今天确实还没用」与「读不到」无法区分。
    const html = renderSwitch(withDaily(0));
    expect(html, '真 0 被显示成「—」—— 用量低的人看不出自己今天还没用').toContain('今日 0');
  });

  it('⚠️ 破坏点：有真实用量时照常显示数字，不被「—」分支吞掉', () => {
    const html = renderSwitch(withDaily(123_456));
    expect(html).toContain('今日 123,456');
  });
});
