/**
 * plan 065 Δ297 —— G-d「额度不足预警」在**客户端药丸**这一层的缺口。
 *
 * ── 先更正一处理解偏差：**G-d 服务端不是「没做」** ──────────────────────────
 *   我动刀前查 plan，发现 [Δ17](#δ17--w1-d-实施记录到期扫描--额度不足预警2026-09-30)
 *   标题就写着「✅ W1-d 实施记录：到期扫描 + 额度不足预警」，且它**真的在**：
 *   `server/app/service/entitlement/alerting.js`（23 KB）+ `config.default.js`
 *   的 `expiryRemindDays='3,1'` / `lowBalanceRatio=0.1` / `lowBalanceTokens=20000`，
 *   19 组断言在 `server/test/app/service/entitlement/alerting.test.js`。
 *   ⇒ 「<3 天」「<10%」两条判据**服务端都判了**，还发了站内通知 / 邮件。
 *
 *   真正的缺口是**另一件事**：那条提醒**到不了用户正在看的那块屏幕**。
 *   药丸挂在聊天输入区、是这条链路上唯一的成本表，而它从不显示临期；
 *   通知要用户主动去通知中心才看得到。plan 自己在 Δ253 立过门槛：
 *   「预警必须**让用户做的事不一样**」—— 只发一封他不会打开的邮件没有做到。
 *
 * ── 缺陷（先于守卫存在）──────────────────────────────────────────────────
 *   客户端 4 个 `nextExpiry` 消费方（药丸 / 我的权益 / 设置页 / 模型管理）
 *   要么**只显示静态日期**、要么**根本不显示**：
 *     · 「有效期至 2026/10/7」—— 今天是 10/05，**还剩几天要用户自己算**；
 *     · 药丸 —— 连静态日期都没有，只有「100 万 算力」六个字。
 *   而 G-d 的两条判据服务端一直在跑，**零处**把「快到期了」送进这些界面。
 *
 * ── 为什么只做「<3 天」这一条 ─────────────────────────────────────────────
 *   「<3 天」只需**一个时刻**（`nextExpiry`）就能判，`/v1/balance` 给了 ⇒ 本刀可做。
 *   「<10% 剩余」需要**分母**（当初发了多少），而 `/v1/balance` 给的是：
 *     · `available` —— 聚合可用
 *     · `total`      —— **各币种当前持有求和**，不是原始发放额
 *     · `nextExpiry` —— 最近一笔额度的到期时刻
 *   ⇒ 分母**不存在**。在客户端硬写「100 万」（G-1 的赠送额）能凑出这个比例，
 *     但那会把一个**服务端常量**复制到客户端：赠送额一改、两仓发版节奏不同步，
 *     用户就会看到一个错的百分比 —— 正是 objective 明令禁止的**漂移**。
 *   ⚠️ 注意这与服务端**不矛盾**：`alerting.js` 有自己的分母（`totalQuota`），
 *     所以服务端那条判据是成立的；缺的只是**下发给客户端的形状**。
 *     推荐解法见 Δ297.4（**接口面变更 ⇒ 需拍板，本刀不实施**）。
 *
 * ── 为什么**不**在本地判定「已过期」────────────────────────────────────
 *   Δ167.2 明确写过：过期一律以服务端给的 `status` 为准，不在本地拿时间比 ——
 *   那会重复发明判定，而两仓是独立发版（Δ59/Δ77 栽过「时区/口径各算各的」）。
 *   本刀只回答「**还剩几天**」这一个倒计时问题，**不碰**过期判定。
 *   读不到 `nextExpiry`（= 没有会到期的额度）时返回 `null`，**不**当成「今天到期」。
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { daysUntilExpiry, expiryWarning, EXPIRY_WARN_DAYS } from '../../../utils/quotaFormat';
import { renderPill, makePillStore, richBalance, RICH_LABEL } from './officialQuotaPillFixtures';

/**
 * ⚠️ 基准时刻必须按**本地**时间构造，不能写死一个 UTC 时刻。
 *   第一版写的是 `Date.parse('2026-10-05T12:00:00.000Z')` —— 在 UTC+8 下那是
 *   本地 10-05 20:00，而「同一天更晚」那个用例的 23:30Z 已经落到**本地 10-06**，
 *   于是 ④ 红了。**红的是夹具的假设，不是被测对象**（与 Δ94「拿审计表码域当
 *   响应体码域」同族）。改成 `new Date(y, m-1, d, h)` 后任何时区都成立。
 */
const NOW = new Date(2026, 9, 5, 20, 0, 0, 0).getTime();   // 本地 2026-10-05 20:00
/**
 * 距 NOW 若干**本地日历日**的 ISO 时刻。
 *
 * ⚠️ 刻意用 `setDate` 而不是 `NOW + n * 86_400_000`：后者是**毫秒**推算，
 *   跨夏令时那条区间只有 23/25 小时，于是它算出的时刻与「n 个日历日之后」
 *   差一天 ⇒ 被测对象（按日历日算）返回 n∓1，用例就红了。
 *   **红的是夹具的假设，不是实现。** `setDate` 保持本地墙钟时间，
 *   与 `daysUntilExpiry` 的口径逐字一致。
 */
const inDays = (n: number): string => {
  const d = new Date(NOW);
  d.setDate(d.getDate() + n);
  return d.toISOString();
};

afterEach(() => { vi.useRealTimers(); });

describe('Δ297.1 纯函数：daysUntilExpiry / expiryWarning', () => {
  it('① 边界：≤3 天提醒，4 天不提醒（阈值就是 plan 写的 <3 天）', () => {
    expect(expiryWarning({ nextExpiry: inDays(1) }, NOW)).toEqual({ days: 1, urgent: true });
    expect(expiryWarning({ nextExpiry: inDays(EXPIRY_WARN_DAYS) }, NOW)).toEqual({ days: 3, urgent: true });
    expect(expiryWarning({ nextExpiry: inDays(EXPIRY_WARN_DAYS + 1) }, NOW)).toEqual({ days: 4, urgent: false });
  });

  it('② ⭐ 读不到一律 null 且**不**提醒（Δ70：读不到 ≠ 0）', () => {
    // null 的真实含义是「没有会到期的额度」，不是「今天到期」
    expect(daysUntilExpiry(null, NOW)).toBeNull();
    expect(daysUntilExpiry(undefined, NOW)).toBeNull();
    expect(daysUntilExpiry('不是时刻', NOW)).toBeNull();
    expect(expiryWarning({ nextExpiry: null }, NOW)).toEqual({ days: null, urgent: false });
    // balance 整个都没有
    expect(expiryWarning(null, NOW)).toEqual({ days: null, urgent: false });
  });

  it('③ 已经过去的那笔（服务端还没翻 status 的窗口）不显示负数天数', () => {
    // Δ167 为此专门开了 includeExpired：服务端可能还没把 status 翻成 expired，
    // 但 nextExpiry 已经是过去时刻 ⇒ 说「-1 天后到期」是荒谬的。
    const r = expiryWarning({ nextExpiry: inDays(-1) }, NOW);
    expect(r.days, '不该把负数天数说给用户').toBe(0);
    expect(r.urgent, '过去时刻仍属「该提醒」那一档').toBe(true);
  });

  it('④ 按**本地日历日**算，不是 ms/86400000（与 formatExpiryDate 同一口径）', () => {
    // NOW = 2026-10-05T12:00Z。构造一个「同一天晚些时候」的到期时刻：
    // 若按 ms 除会得到小数天（0.5），按日历日则是 0。
    const sameDayLater = new Date(2026, 9, 5, 23, 30, 0, 0).toISOString();
    expect(daysUntilExpiry(sameDayLater, NOW)).toBe(0);
    // 跨一个午夜就是 1 天，哪怕只差几个小时
    const nextDayEarly = new Date(2026, 9, 6, 0, 30, 0, 0).toISOString();
    expect(daysUntilExpiry(nextDayEarly, NOW)).toBe(1);
  });
});

describe('Δ297.2 渲染：药丸必须**用之前就告诉**用户', () => {
  const renderAt = (nowIso: string, balance: unknown) => {
    vi.useFakeTimers();
    vi.setSystemTime(nowIso === 'NOW' ? NOW : Date.parse(nowIso));
    return renderPill(makePillStore({ balance }));
  };

  it('① 承重：余额还有 + 3 天内到期 ⇒ 文案出现「天后到期」', () => {
    const html = renderAt('NOW', richBalance({ nextExpiry: inDays(2) }));
    expect(html).toContain(RICH_LABEL);
    expect(html, '临期必须在文案里说出来，不能只靠变色').toContain('2 天后到期');
  });

  it('② 不临期（4 天）⇒ 不得出现任何到期字样', () => {
    const html = renderAt('NOW', richBalance({ nextExpiry: inDays(4) }));
    expect(html).not.toContain('天后到期');
    expect(html).not.toContain('今天到期');
  });

  it('③ ⭐ `nextExpiry` 为 null ⇒ 绝不凭空说「今天到期」（防空抽式的假警告）', () => {
    const html = renderAt('NOW', richBalance({ nextExpiry: null }));
    expect(html).not.toContain('到期');
  });

  it('④ 与日 cap 正交：两条同时成立时两个都说（不互相顶掉）', () => {
    const html = renderAt('NOW', richBalance({
      nextExpiry: inDays(2),
      dailyCap: 100_000,
      dailyUsed: 95_000,   // ratio 0.95 ≥ 0.9 ⇒ 日 cap 那一档也成立
    }));
    expect(html).toContain('今日快用完');
    expect(html).toContain('2 天后到期');
  });

  it('⑤ ⭐ 余额三档（用完/过期/从来没有）**不叠加**临期（守住 Δ167.2 的区分）', () => {
    const html = renderAt('NOW', richBalance({
      available: 0,
      nextExpiry: inDays(1),
      items: [{ status: 'expired' }],
    }));
    expect(html, '过期这一档有自己的专属文案').toContain('额度已过期');
    expect(html, '把「1 天后到期」塞进「已过期」是自相矛盾的话').not.toContain('天后到期');
  });
});
