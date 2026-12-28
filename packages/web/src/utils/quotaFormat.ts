/**
 * 额度数字的**格式化**与**归因** —— 三个界面（药丸 / 我的权益 / 模型管理）共用。
 *
 * ⚠️⚠️ plan 065 Δ170：为什么它们不住在组件文件里
 *
 *   原先 `formatQuota` / `quotaShortfallKind` 声明在 `components/chat/OfficialQuotaPill.tsx`
 *   （`formatQuota` 更是从 v1.0.28 就在那儿），于是设置页与模型管理只能
 *   **从聊天组件 import 工具**。那不是「复用」，是「散落」：
 *     · 工具的**位置**跟着第一个使用者的渲染需求走；
 *     · 改聊天组件时会顺手改到别的页面的数字格式，而两者根本无关；
 *     · 想找「额度怎么显示」的人会在组件目录里翻，而不是在 `utils/`。
 *
 *   ⇒ 搬到这里。**没有 re-export**：从原处再导一份等于**开第二个入口**，
 *   下一个人照着旧路径 import 就又漂回去了（§10 单一机制）。
 *   所有 importer 一律改为从 `utils/quotaFormat` 取。
 *
 * ── 本模块**刻意不 import store 的类型** ──────────────────────────────────
 *   它只声明自己真正需要的**结构形状**（`items[].status`），
 *   零耦合 ⇒ 任何界面拿自己那份 balance 都能直接用，
 *   也不会形成 `utils → store` 的反向依赖。
 */

/** 服务端可能给出的余额条目状态（`/v1/balance` 的 `breakdown[].status`）。 */
export interface QuotaBalanceLike {
  items?: Array<{ status?: string }>;
  dailyCap?: number | null;
  dailyUsed?: number | null;
}

/**
 * 今日额度**已用满**了吗（plan 065 Δ172）—— 这是一个与余额**无关**的阻断。
 *
 * ⚠️⚠️ 为什么它**必须**是独立判据，不能并进 `quotaShortfallKind` 的三档：
 *   日上限是**另一个维度**上的「今天发不出去」，而余额可能完全充足。
 *   并进去只能变成第四个 `kind`，而那三档的语义全是「**这笔额度**怎么了」
 *   （用完 / 过期 / 从来没有）。把日上限塞进去，用户会看到「算力已用完」——
 *   而他账上明明还有 50 万。那是本 plan 明令禁止的谎报（Δ167 刚修掉
 *   「过期」被说成「用完」那一族）。
 *   ⇒ 两条判据**并联**：先说「你今天发不出去」，若连余额也没了，
 *     那条余额的话更强、更具体（他连明天都等不到），优先说余额。
 *
 * 判据与**闸门逐字一致**：`consumption.precheck` 里是
 * `if (daily.tokens >= dailyCap) reason = 'daily_cap_reached'`
 * （`ddn-hub/server/app/service/entitlement/consumption.js:565`），
 * 而 `/v1/balance` 的 `daily` 也来自同一个 `getDailyUsage` 调用
 * ⇒ 界面判「已满」与服务端拒放行是**同一个事实**，不是两套估算。
 *
 * ⚠️ `dailyCap` 为 null 时**不得**判为已满（运营没配日上限 = 没有日上限，
 * 不是「不知道」也不是「用满了」）—— 与 Δ70「读不到 ≠ 0」同一条铁律。
 */
export function dailyCapReached(balance: QuotaBalanceLike | null): boolean {
  const cap = balance?.dailyCap;
  const used = balance?.dailyUsed;
  return cap != null && cap > 0 && used != null && used >= cap;
}

/**
 * 今日额度**已用比例**，读不到时返回 `null`。
 *
 * ⚠️ `null` ≠ `0`：运营没配日上限（`dailyCap` 为 null）表示**没有上限**，
 *   不是「一点没用」，也不是「不知道」—— 与 Δ70「读不到 ≠ 0」同一条铁律。
 *
 * ⭐ **这是全仓唯一一处做这个除法的地方**（plan 065 Δ258）。
 *   药丸的**配色**与**文案**都要用它；若两处各写一遍 `dailyUsed / dailyCap`，
 *   改阈值时必然只改一处（§10 单一机制）。
 */
export function dailyCapRatio(balance: QuotaBalanceLike | null): number | null {
  const cap = balance?.dailyCap;
  const used = balance?.dailyUsed;
  if (cap == null || cap <= 0 || used == null) return null;
  return used / cap;
}

/**
 * 接近日上限的**预警线**。文案用它，配色用「≥ 同一阈值」——
 * ⚠️ 两者**不是同一个谓词**：已经用满（ratio ≥ 1）时配色仍应是琥珀，
 * 但文案那格归「今日算力已用完」，**不能**再说「快用完」。
 */
export const DAILY_CAP_WARN_RATIO = 0.9;

/**
 * ⭐ 额度**离到期**还有几天算「该提醒」（plan 065 G-d「<3 天」，Δ297）。
 *
 * 放在这里而不是药丸里，与 `DAILY_CAP_WARN_RATIO` 同一个理由（§10 单一机制）：
 * 阈值会被「文案」和「配色」两处用到，两处各写一遍 `3` 必然只改一处。
 */
export const EXPIRY_WARN_DAYS = 3;

/**
 * `nextExpiry` 距今还有几个**本地日历日**，读不到返回 `null`。
 *
 * ⚠️ 为什么按**日历日**而不是 `ms / 86400000`：`formatExpiryDate` 写明了
 *   「额度到期对用户是**哪一天的事**，按用户自己的时区显示那天」——
 *   同一份数据的两个读数必须同口径，否则药丸会一边说「10/7 到期」
 *   一边说「还有 2 天」（东八区下午 6 点算正好 2 天多，向上取整就成了 3 天）。
 *
 * ⚠️ 读不到 / 非法时刻返回 `null` 而**不是 0**（Δ70「读不到 ≠ 0」）：
 *   `nextExpiry` 为 null 的真实含义是「**没有会到期的额度**」
 *   （服务端只在有 `status: 'active'` 且有 `expiresAt` 的条目时才给这个字段），
 *   把它当成「今天到期」会凭空造出一次虚假的紧迫感。
 *
 * ⚠️ 本函数**不判定「已过期」**——那仍以服务端给的 `status` 为准（Δ167.2）。
 *   它只回答「还剩几天」这一个**倒计时**问题。
 */
export function daysUntilExpiry(
  iso: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  // 两个时刻各取本地日历日的零点，再除以一天的毫秒数
  const from = new Date(nowMs); from.setHours(0, 0, 0, 0);
  const to = new Date(d.getTime()); to.setHours(0, 0, 0, 0);
  return Math.round((to.getTime() - from.getTime()) / 86_400_000);
}

/**
 * 该不该提醒「快到期了」，以及还剩几天（供文案直接用）。
 *
 * @returns `{ days, urgent }`；`urgent=false` 表示不用提醒。
 *   读不到 `nextExpiry` 时 `days` 为 `null`、`urgent` 为 `false`。
 */
export function expiryWarning(
  balance: { nextExpiry?: string | null } | null | undefined,
  nowMs?: number,
): { days: number | null; urgent: boolean } {
  const days = daysUntilExpiry(balance?.nextExpiry, nowMs);
  if (days == null) return { days: null, urgent: false };
  // 负数 = 服务端还没把它标成 expired 的那个窗口（Δ167 专门为此开了
  // `includeExpired`），此时**不**说「已过期」，但也不该说「还有 -1 天」。
  return { days: Math.max(days, 0), urgent: days <= EXPIRY_WARN_DAYS };
}

/**
 * ISO 时刻 → 本地日期（"2026/10/7"）。
 *
 * ⚠️ plan 065 Δ280：为什么它从 `AccountTab.tsx` 搬到这里 ——
 *   它原本是 `AccountTab` 里的**局部** `fmtDate`，只有一个调用方时那不算问题。
 *   Δ280 给「用户中心」弹窗接真数据源后，它有了**第二个**消费方，而
 *   `AccountTab` 与 `MemberBenefitsModal` 是两个毫不相干的界面 ——
 *   让用户中心从设置页 import 工具，就是本文件头里 Δ170 点名的那个反模式
 *   （「工具的位置跟着第一个使用者的渲染需求走」）。
 *
 * ⭐ 语义是**本地日期**：额度到期对用户是「哪一天的事」，
 *   按用户自己的时区显示那天即可（账务时区那种「几点几分」的问题归
 *   `fmtZonedMoment`，那是另一件事、另一个界面）。
 *
 * ⚠️ 读不到 / 非法时刻一律 `—`，**不返回空串**：空串在界面上是「什么都没有」，
 *   而真相是「不知道」（与本文件通篇的 Δ70 纪律同一条）。
 */
export function formatExpiryDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('zh-CN');
}

/** 1234567 → "123.5万"。小于 1 万直接显示原值，避免 "0.9万" 这种反直觉读数。 */
export function formatQuota(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens < 10_000) return String(Math.round(tokens));
  if (tokens < 100_000_000) {
    const wan = tokens / 10_000;
    return `${wan >= 100 ? Math.round(wan) : wan.toFixed(1)}万`;
  }
  return `${(tokens / 100_000_000).toFixed(1)}亿`;
}

/**
 * 额度为零时的**归因**（plan 065 Δ167.2）—— 药丸与「我的权益」共用这一份。
 *
 * ⚠️⚠️ 为什么必须是**一个**函数而不是两个组件各判一次：
 *   「过期」与「耗尽」的补救完全不同（等下次发放 / 续期），
 *   而这两个界面是同一份数据的两个出口 —— 药丸说「用完了」、
 *   「我的权益」说「已到期」，用户只会认为其中一个是 bug。
 *   ⇒ 单一机制（coding-standards §10）：`AccountTab` 直接 import 它。
 *
 * 四档（互斥，按顺序判）：
 *   `exhausted` | `active` 且读数为 0 → **用完**（他确实有/用过这笔额度）
 *   `expired`                         → **过期**（7 天赠送到期，一次都没用过）
 *   什么都没有                        → **从来没有**（赠送还没发 / 已被撤销）
 *
 * ⭐ `active && available === 0` 不是多余的：服务端「扣到 0」与「翻成
 *   `exhausted`」是**两次**写入 ⇒ 中间存在一个 active 且读数为 0 的窗口，
 *   那个窗口里说「没有额度」是错的。
 *
 * ⭐ 判据只用**服务端给的 `status`**，不在本地拿 `expiresAt` 比时间 ——
 *   客户端与服务端是两个独立发版的仓，各自判过期必然漂（Δ59/Δ77 同课）。
 */
export type QuotaShortfallKind = 'exhausted' | 'expired' | 'none';

export function quotaShortfallKind(balance: QuotaBalanceLike | null): QuotaShortfallKind {
  const items = balance?.items ?? [];
  // ① 优先于 ②：两者同时存在时用户**确实**用掉了一部分，
  // 而「续期」是对那部分唯一的补救；顺序反了会把刚续期的用户
  // 继续说成「过期了」，那是另一种误导。
  if (items.some(i => i.status === 'exhausted') || items.some(i => i.status === 'active')) {
    return 'exhausted';
  }
  if (items.some(i => i.status === 'expired')) return 'expired';
  return 'none';
}

/** 药丸用的一句短文案。 */
export function quotaShortfall(balance: QuotaBalanceLike | null): { kind: QuotaShortfallKind; label: string } {
  const kind = quotaShortfallKind(balance);
  return {
    kind,
    label: kind === 'exhausted' ? '算力已用完' : kind === 'expired' ? '额度已过期' : '暂无可用算力',
  };
}
