/**
 * Δ172 —— 药丸必须能表达**第四个真值**：「今日额度已用满，但余额还在」。
 *
 * ── 缺陷 ──────────────────────────────────────────────────────────────
 * 标签只按 `available` 分支（`exhausted` / `expired` / `none` 三档），
 * 于是「今天发不出去」这个状态**无处可表达**。
 * 日上限已用满时 `available > 0` ⇒ 标签仍是「50万 算力」，
 * 组件只把 `TONE_LOW` 从灰改成琥珀 ⇒ **一个正数摆在不能用的地方**。
 *
 * 用户因此只能撞到 402 才知道今天发不出去。而药丸存在的意义正是
 * 「用之前就告诉他」—— 它自己那段注释写的就是
 * 「今天就可能被拒，**值得提前说**」：
 * ⭐ **代码只做到了变色，注释描述的是它做不到的那件事。**
 *
 * ⚠️ 另两处出口早就说清楚了：`AccountTab` 有「今日已用 X / Y」+「几点重置」
 * （Δ60，2026-10-03 该页已删除；「几点重置」随之消失，**这条描述里的一半不再成立**），
 * `OfficialGatewaySwitch` 有「· 今日 X / Y」⇒ **三个出口里只有药丸表达不了**。这是 Δ167「同一份数据的多个出口必须共用一份归因」的第**四**个真值，
 * 而它从来没进过共享机制。
 *
 * ── 为什么判据要独立，不能并进三档 ──────────────────────────────────────
 * 那三档的语义全是「**这笔额度**怎么了」。日上限是**另一个维度**：
 * 余额可能还剩 50 万。并进去只能变成第四个 `kind`，用户会看到
 * 「算力已用完」—— 而他账上明明还有 50 万。
 * 那是 Δ167 刚修掉的「过期被说成用完」那一族的**同款谎报**。
 *
 * ── 判据与服务端闸门逐字一致（不是两套估算）──────────────────────────
 * `consumption.precheck`：`if (daily.tokens >= dailyCap) reason = 'daily_cap_reached'`
 * （ddn-hub `service/entitlement/consumption.js:565`），而 `/v1/balance` 的
 * `daily` 也来自同一个 `getDailyUsage` ⇒ 界面说「已满」= 服务端会拒。
 */
import { describe, it, expect } from 'vitest';

import { makePillStore, renderPill, richBalance, RICH_LABEL } from './officialQuotaPillFixtures';

/** 药丸从 **store** 读 balance（不是 props）⇒ 必须包 `<Provider>`，
 *  而不包会在 `useSelector` 处直接抛。夹具与既有那份守卫**共用**，
 *  免得两份 `makeStore` 各自漂移（Δ170 收敛 `stripComments` 的同因）。 */
const bal = richBalance;
const pill = (balance: unknown) => renderPill(makePillStore({ balance }));

describe('Δ172 药丸：今日额度已用满是第四个真值', () => {
  it('① ⭐ 余额还在 + 今日已用满 ⇒ 必须说出真相，不得显示那个余额数', () => {
    const html = pill(bal({ dailyCap: 10_000, dailyUsed: 10_000 }));

    // 这就是缺陷本身：一个**正数**摆在不能用的地方。
    expect(html, '日上限已用满却还显示「50万 算力」—— 用户会以为一切正常').not.toContain(RICH_LABEL);
    expect(html).toContain('今日算力已用完');
  });

  it('② 余额也没了 ⇒ 余额那句话优先（更具体：他连明天都等不到）', () => {
    const html = pill(bal({ available: 0, dailyCap: 10_000, dailyUsed: 10_000,
      items: [{ status: 'exhausted' }] }));

    expect(html).toContain('算力已用完');
    expect(html, '余额为空时不该再提「今日」—— 那是较弱的那条真话').not.toContain('今日算力已用完');
  });

  it('③ ⚠️ 反向对照：今日**没**用满 ⇒ 不得出现那句话', () => {
    // 没有这条，① 可能是一条「只要 dailyCap 非零就红」的断言。
    const below = pill(bal({ dailyCap: 10_000, dailyUsed: 9_999 }));
    expect(below).not.toContain('今日算力已用完');
    expect(below).toContain(RICH_LABEL);

    // ⭐ 而「差 1」这个边界不是随手挑的：闸门用的是 `>=`，
    // 所以 `used === cap` 必须**已经**算满（① 验的正是这一格）。
    const exact = pill(bal({ dailyCap: 10_000, dailyUsed: 10_000 }));
    expect(exact).toContain('今日算力已用完');
  });

  it('④ ⚠️ 反向对照：`dailyCap` 读不到 ⇒ 不得说「已用完」（Δ70 同一条铁律）', () => {
    // `dailyCap == null` 有两种真实含义：运营没配日上限 / 响应形状变了。
    // 两种都**不是**「今天用满了」。说满了就是编造一个并不存在的限制。
    expect(pill(bal({ dailyCap: null, dailyUsed: 99_999 }))).not.toContain('今日算力已用完');
    expect(pill(bal({ dailyCap: null, dailyUsed: 99_999 }))).toContain(RICH_LABEL);
    // `dailyUsed` 读不到同理：不能用 0 冒充「已用」。
    expect(pill(bal({ dailyCap: 10_000, dailyUsed: null }))).not.toContain('今日算力已用完');
    // cap 为 0 也**不是**「已用满」—— 那是「没配上限」，闸门同样不拦。
    expect(pill(bal({ dailyCap: 0, dailyUsed: 10_000 }))).not.toContain('今日算力已用完');
  });

  it('⑤ 不得染成红色 —— 红色在这个组件里已被「余额耗尽」占用', () => {
    // 两档都是「今天发不出去」，但补救完全不同（等明天 vs 去续费）。
    // 染成同一档颜色，等于把两种真值折叠成一个信号 —— Δ167 的反面。
    const capped = pill(bal({ dailyCap: 10_000, dailyUsed: 10_000 }));
    const empty = pill(bal({ available: 0, items: [{ status: 'exhausted' }] }));

    expect(capped).toContain('amber');
    expect(empty).toContain('red');
    expect(capped, '日上限用满不得与余额耗尽同色').not.toContain('red');
  });
});
