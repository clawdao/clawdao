// 用户中心 / 我的权益 popup。
//
// Planning: docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md §0.0 Δ280。
//
// ── Δ280：这里原来长什么样 ────────────────────────────────────────────────
// 界面上写着「我的点数 0 / 大模型能量 0.00K / 终身版 / 到期 2036/5/6 / 剩 3516 天 /
// 设备 3/」——**全部是 `membershipService` 写死的**，而它自己的注释写着
// "returns a **mocked** snapshot"。同时设置页「账号与算力」已经把同一件事
// 接到了真账本（`/v1/balance`）⇒ 全 App 出现「一真一假」两份「我的权益」，
// 而假的那份更显眼（点自己头像一步可达 vs 设置里两步）。
//
// ── 为什么不是「把 mock 换成真值」 ────────────────────────────────────────
// 真值只有一类：**算力余额**（`officialGateway.balance`）。
// 「点数」「终身版」「设备数」是 limschain.com 的商业产品概念，`/v1/balance`
// 根本不返回它们 ⇒ 只能接一个永久的 `—`。而永久的 `—` 与
// 「读不到」长得一模一样，用户只会以为这个页面坏了
// （这是 Δ70「不知道不许显示成 0」在**布局**上的同一个病）。
// ⇒ 结论：**没有数据源的字段从界面上删掉**，不留占位。
//
// ── 数据从哪来（单一机制） ────────────────────────────────────────────────
// `state.officialGateway` —— 与聊天药丸（`OfficialQuotaPill`）、
// 模型管理（`OfficialGatewaySwitch`）**同一个 slice、同一组格式化纯函数**。
// 2026-10-03：原设置页「账号与算力」（`AccountTab`）已删除，其明细两块搬到这里。
// 本组件不读 localStorage、不自己发请求算账、不做任何加减。
//
// ⚠️ 为什么**挂载时要自己去取一次**：药丸只在「官方算力已开启」时才轮询，
//   而这个弹窗从自己头像就能进（开关关着也能进）⇒ 不取就永远是「—」，
//   「接真数据源」就只接了一半。取数用的是**同一个 thunk**，
//   不是第二套请求逻辑。

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  CheckBadgeIcon,
  CloudIcon,
  ComputerDesktopIcon,
  PlayIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { i18nService } from '../../services/i18n';
import { openExternal } from '../../services/imChannel/port';
import { getDdnHubPurchaseUrl } from '../../services/ddnHubConfig';
import { useDdnHubAccountSession } from '../../hooks/useDdnHubAccountSession';
import type { AppDispatch, RootState } from '../../store';
import { fetchOfficialGatewayBalance } from '../../store/officialGatewayThunks';
import { pickBalanceError } from '../../store/officialGatewaySlice';
// 格式化/归因是共享纯函数（Δ170 搬到 utils/，Δ280 又加了 formatExpiryDate）。
import { formatExpiryDate, formatQuota, quotaShortfall } from '../../utils/quotaFormat';
// 2026-10-03：设置页「账号与算力」（AccountTab）已删除，它的两块内容搬到这里，
// 并各自拆成独立组件 —— 弹窗搬完会到 620 行，越过仓库的 500 行软阈值
// （scripts/check-file-length.mjs），而这两块之间没有共享状态，拆开各自更自洽。
import AccountUsageSection from './AccountUsageSection';
import QuotaBreakdown from './QuotaBreakdown';
// ⭐ plan 159：组织切换已从「用户中心下拉」移到对话内的 select_tenant
//   （多组织时弹窗选择 / 提示词显式指定）⇒ 不再有 DaoSwitchSection 区块。
//   原因：靠用户记得切下拉正是 plan 158「文章发错组织」事故的根因。
import {
  membershipService,
  type MembershipFeature,
  type MembershipInfo,
} from '../../services/membershipService';
import AccountAvatar from './AccountAvatar';

interface MemberBenefitsModalProps {
  onClose: () => void;
  /**
   * 登出。**必须**由 App 把它唯一的登出入口传进来 ——
   * `App.handleClearAccount` 同时清了 `accountBridge` 与
   * `officialGatewaySlice` 的余额缓存（Δ164），本组件自己再清一遍就是
   * 第二份机制，且必然漏掉其中一半。
   */
  onLogout: () => void | Promise<void>;
}

/**
 * ⭐ v1.0.40 / plan 196 P1-5 —— 续期/充值把人送到**购买页**（不是官网首页）。
 *
 * 购买页 URL 只有一份实现（`getDdnHubPurchaseUrl`），两处入口共用：
 * 本弹窗的「续期」与 `LLMRequiredModal` 的「去续费」。
 * （旧值是硬编码的 `https://limschain.com` 首页 —— 用户到了那儿没有任何可买的东西。）
 */

// Inline crown — heroicons/24/outline doesn't ship one. Hand-rolled
// SVG so the icon is crisp at any size.
const CrownIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
    <path d="M3 7l4 4 5-6 5 6 4-4-2 11H5L3 7zm2 13h14v2H5v-2z" />
  </svg>
);

const FEATURE_ICONS: Record<MembershipFeature['iconKind'], React.FC<{ className?: string }>> = {
  crown: CrownIcon,
  cloud: CloudIcon,
  play: PlayIcon,
  monitor: ComputerDesktopIcon,
};

const FEATURE_BG: Record<MembershipFeature['accent'], string> = {
  orange: 'bg-orange-500',
  blue: 'bg-blue-500',
  cyan: 'bg-cyan-500',
  green: 'bg-emerald-500',
};

const t = (key: string, fallback: string) => {
  const value = i18nService.t(key);
  return value === key ? fallback : value;
};

const MemberBenefitsModal: React.FC<MemberBenefitsModalProps> = ({ onClose, onLogout }) => {
  const dispatch = useDispatch<AppDispatch>();
  const balance = useSelector((state: RootState) => state.officialGateway.balance);
  const gatewayStatus = useSelector((state: RootState) => state.officialGateway.status);
  // ⚠️ 2026-10-16：这里原来读的是 `state.officialGateway.error`，也就是那句
  //   「无法读取算力余额」的**兜底文案** —— 而 thunk 记下来的**具体原因**
  //   （网络异常 / HTTP 状态码 / 响应不是合法 JSON）躺在 `balanceError` 里
  //   **一个消费者都没有**。用户看到的因此永远是一句查不出问题的提示。
  //   判据与口径见 `officialGatewaySlice.ts → pickBalanceError`。
  const gatewayError = useSelector((state: RootState) =>
    pickBalanceError(state.officialGateway),
  );
  // 登录态走共享 hook（Δ280）：本组件原来收 App 传来的 `accountSession` prop，
  // 而 App 那份只在**挂载 / deep-link 回调 / 切 DAO / 登出**时更新 ——
  // 浏览器里登录成功而 deep-link 没送达时，prop 会一直是旧的。
  // hook 订阅 `clawdao:account-session-changed`，零延迟、零请求。
  const { session, loggedIn, login, refresh: refreshSession } = useDdnHubAccountSession();

  const [info, setInfo] = useState<MembershipInfo | null>(null);

  // 手动「刷新」的信号量：传给 <AccountUsageSection /> 强制它重跑取数 effect。
  // 用量取数与周期/切 DAO 的状态都在那个组件里，这里不重复一份（§10 单一机制）。
  const [refreshTick, setRefreshTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    void dispatch(fetchOfficialGatewayBalance({}));
  }, [dispatch]);

  /**
   * ⭐ v1.0.40 / plan 196 P1-5 —— **余额与用量联动**。
   *
   * 此前余额只在挂载时取一次、用量也只在挂载 / 切周期 / 切 DAO / 手点刷新时取
   * ⇒ 用户聊完一轮回来，两块数字都不动，只能手点「刷新」。
   *
   * 现在：余额每变一次（挂载取数落地 / 手动刷新 / 聊天药丸轮询写回 store /
   * 买完算力包到账），用量明细跟着重拉一次。
   * ⚠️ 不会自激：`AccountUsageSection` 在本弹窗里 `refetchBalanceOnChange=false`
   *   ⇒ 它重拉用量**不会**反过来改余额。
   */
  const balanceSeenRef = useRef(false);
  useEffect(() => {
    if (!balanceSeenRef.current) {
      // 首次挂载：用量区块自己会取一次，不重复触发。
      balanceSeenRef.current = true;
      return;
    }
    setRefreshTick((n) => n + 1);
  }, [balance]);

  useEffect(() => {
    let active = true;
    membershipService.getMembershipInfo().then((data) => {
      if (active) setInfo(data);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshSession();
      void dispatch(fetchOfficialGatewayBalance({}));
      setRefreshTick((n) => n + 1);
    } finally {
      setRefreshing(false);
    }
  }, [dispatch, refreshSession]);

  const displayName = session?.displayName || t('userCenterFallbackName', 'admin');
  const avatarUrl = session?.avatarUrl;

  // ⚠️ 三种「没有数」必须长得不一样（Δ47/Δ70 在这个界面上的落点）：
  //   未登录 → 让他去登录；读失败 → 说读失败并带出原因；正在取 → 说正在取。
  //   把它们合成一句「暂无算力」，用户会以为额度被扣了/赠送没到账。
  const note: string | null = !loggedIn
    ? '未登录亿检链账号。登录后可查看赠送额度与用量明细，未登录也能用自己的 API Key。'
    : balance
      ? null
      : gatewayStatus === 'error'
        ? `余额读取失败：${gatewayError ?? '未知原因'}`
        : '正在读取余额…';

  const available = balance?.available ?? null;
  // ⚠️ `available <= 0` 有三种成因，补救完全不同（Δ167.2），归因走**同一个**函数 ——
  //   药丸与设置页也在用它；三个出口各判一次，用户只会认为其中一个是 bug。
  //   连**措辞**也取自 `quotaShortfall`（`kind` + `label`），不是各写一句：
  //   同一个事实被两个界面说成两句话，用户只会认为其中一个是 bug。
  //
  // ⚠️⚠️ 这里用 `null` 表示「不适用」，**不能**拿 `kind === 'none'` 当哨兵 ——
  //   `'none'` 本身是一个**有意义的答案**（「他从来没有额度：赠送没发 / 被撤销」），
  //   与 `'exhausted'` / `'expired'` 并列三档。首版把两者合成了一个值，
  //   于是这一档永远渲染不出来 —— 而它恰好是最需要说清楚的一档：
  //   说成「已用完」等于告诉他「你烧掉了额度」，而他一次都没用过。
  const shortfall = available != null && available <= 0 ? quotaShortfall(balance) : null;

  /**
   * 日上限是**另一个维度**的额度：没配就没有这一格（null ≠ 0，Δ96/Δ172）。
   *
   * ⭐ v1.0.40 / plan 196 P1-5 —— **过期时不再显示「今日 X / Y」**。
   * 服务端口径：额度过期后 precheck 直接 402，日上限**不再有意义**。
   * 把它和「剩余 0 · 额度已过期」并排显示，用户会读成「今天还能用 20 万」
   * （2026-12-18 用户截图批注）。
   */
  const showDaily =
    balance != null
    && balance.dailyCap != null
    && balance.dailyCap > 0
    && shortfall?.kind !== 'expired';

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center modal-backdrop" onClick={onClose}>
      <div
        className="modal-content mx-4 flex max-h-[85vh] w-full max-w-md flex-col overflow-y-auto overflow-x-hidden rounded-2xl border border-claude-border bg-claude-surface shadow-modal dark:border-claude-darkBorder dark:bg-claude-darkSurface"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-4 pb-1">
          <div className="text-base font-semibold text-claude-text dark:text-claude-darkText">
            {t('userCenterTitle', '用户中心')}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-claude-textSecondary transition-colors hover:bg-claude-surfaceHover dark:text-claude-darkTextSecondary dark:hover:bg-claude-darkSurfaceHover"
            aria-label={t('close', '关闭')}
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        {/* User row */}
        <div className="flex items-center justify-between px-5 pt-2 pb-1">
          <div className="flex items-center gap-3">
            <AccountAvatar avatarUrl={avatarUrl} name={displayName} size="md" />
            <div>
              <div className="text-sm font-semibold text-claude-text dark:text-claude-darkText">
                {displayName}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-claude-textSecondary dark:text-claude-darkTextSecondary">
                <span className="inline-flex items-center gap-0.5 rounded-md bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                  <CheckBadgeIcon className="h-3 w-3" />
                  {loggedIn ? t('userCenterConnected', '已连接') : t('userCenterDisconnected', '未连接')}
                </span>
                {session?.daoName && <span>· {session.daoName}</span>}
              </div>
            </div>
          </div>
          {/* Δ280：原来这两个分支的按钮都没有 onClick —— 一个点了没反应的
              「登录」比没有更糟。登录走共享 hook，登出走 App 的唯一出口。 */}
          <button
            type="button"
            onClick={() => { if (loggedIn) void onLogout(); else void login(); }}
            className="rounded-md border border-claude-border bg-claude-surface px-3 py-1.5 text-xs font-medium text-claude-text transition-colors hover:bg-claude-surfaceHover dark:border-claude-darkBorder dark:bg-claude-darkSurface dark:text-claude-darkText dark:hover:bg-claude-darkSurfaceHover"
          >
            {loggedIn ? t('userCenterLogout', '退出') : t('userCenterLogin', '登录')}
          </button>
        </div>

        {/* 算力：唯一的真值是官方网关账本 */}
        <div className="mx-5 mt-3 rounded-xl border border-claude-border bg-claude-surfaceInset/40 p-4 dark:border-claude-darkBorder dark:bg-claude-darkSurfaceHover/30">
          {loggedIn && balance && (
            <div className="flex items-end justify-between gap-3">
              <div className="flex gap-6">
                <div>
                  <div className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                    剩余算力
                  </div>
                  {/* ⚠️ Δ70：`null` 是「读不到」，必须显示「—」而不是 0。
                      红色的 0 等于对外宣称「你一点算力都没有」。 */}
                  <div
                    data-testid="memberbenefits-available"
                    className={`mt-1 text-2xl font-bold ${available != null && available <= 0 ? 'text-red-500' : 'text-amber-500'}`}
                  >
                    {available == null ? '—' : formatQuota(available)}
                  </div>
                </div>
                {showDaily && (
                  <div>
                    <div className="text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                      今日已用 / 上限
                    </div>
                    {/* 同 Δ78：读不到不是「今天用了 0」。 */}
                    <div data-testid="memberbenefits-daily" className="mt-1 text-2xl font-bold text-amber-500">
                      {balance.dailyUsed == null ? '—' : formatQuota(balance.dailyUsed)}
                      <span className="text-sm font-normal text-claude-textSecondary dark:text-claude-darkTextSecondary">
                        {' '}/ {formatQuota(balance.dailyCap as number)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => void openExternal(getDdnHubPurchaseUrl())}
                className="shrink-0 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
              >
                {t('userCenterRenew', '续期')}
              </button>
            </div>
          )}

          {note && (
            <p
              data-testid="memberbenefits-gateway-note"
              className={`text-[11px] text-claude-textSecondary dark:text-claude-darkTextSecondary ${loggedIn && balance ? 'mt-3' : ''}`}
            >
              {note}
            </p>
          )}

          {/* Δ167.2 同一份归因：过期 ≠ 用完，说错会让用户以为烧掉了额度。 */}
          {shortfall !== null && (
            <p
              data-testid="memberbenefits-shortfall"
              className="mt-3 text-[11px] text-amber-700 dark:text-amber-300"
            >
              {shortfall.label}
              {shortfall.kind === 'exhausted'
                ? '：可以在购买页续费，或改用自己的 API Key。'
                : shortfall.kind === 'expired'
                  ? '：那笔赠送已经失效，可去购买页看看，或改用自己的 API Key。'
                  : '：登录亿检链账号可查看赠送，或改用自己的 API Key。'}
            </p>
          )}

          {balance?.nextExpiry && (
            <p className="mt-3 text-[11px] text-claude-textSecondary dark:text-claude-darkTextSecondary">
              最近一笔到期：{formatExpiryDate(balance.nextExpiry)}
            </p>
          )}

          {/* 分额度明细：纯展示组件（2026-10-03 从 AccountTab 搬来，该页已删除）。
              门槛与本页上方「剩余算力」一致（`balance` 有值即可），
              **不跟设置页那样再要求官方算力已开启** ——
              那个门槛在这个界面上不存在（这里读的就是账本），照抄会让
              「有额度却看不到明细」变成一个查不出原因的现象。
              空列表时组件自己返回 null（见 QuotaBreakdown 的注释）。 */}
          {balance && <QuotaBreakdown items={balance.items} />}

          {/* 原来这里是「完整明细与用量：设置 › 账号与算力」——
              它把这份明细指给一个**已被删掉**的页面。搬完之后这里就是明细本身，
              留下的位置给「刷新」：下面「用量加载失败」明说「点刷新重试」，
              没有这个按钮那句话就是空的。 */}
          <div className="mt-3 flex justify-end border-t border-claude-border pt-3 dark:border-claude-darkBorder">
            <button
              type="button"
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              data-testid="memberbenefits-refresh"
              className="rounded-md border border-claude-border bg-claude-surface px-2.5 py-1 text-[11px] font-medium text-claude-text transition-colors hover:bg-claude-surfaceHover disabled:opacity-50 dark:border-claude-darkBorder dark:bg-claude-darkSurface dark:text-claude-darkText dark:hover:bg-claude-darkSurfaceHover"
            >
              {refreshing ? '刷新中…' : '刷新'}
            </button>
          </div>
        </div>

        {/* 用量明细：2026-10-03 从 AccountTab 搬来（该页已删除），
            拆成自带取数状态的独立组件。门槛与旧页面一致：未登录不渲染
            （没有账号就没有账本）。 */}
        {loggedIn && (
          <AccountUsageSection
            daoId={session?.daoId}
            refreshTick={refreshTick}
          />
        )}


        {/* 会员版 / 4 features —— Δ275：已知的能力缺口必须当场可见 */}
        <div className="mx-5 mt-3 mb-5 rounded-xl border border-claude-border bg-claude-surface p-4 dark:border-claude-darkBorder dark:bg-claude-darkSurface">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-claude-text dark:text-claude-darkText">
                {t('userCenterMembershipTitle', '会员版')}
              </div>
              <div className="mt-0.5 text-[11px] text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {t('userCenterMembershipSubtitle', '开通享受更多权益')}
              </div>
            </div>
            <span className="shrink-0 rounded-full bg-claude-surfaceInset px-2 py-0.5 text-[10px] text-claude-textSecondary dark:bg-claude-darkSurfaceHover dark:text-claude-darkTextSecondary">
              尚未接入
            </span>
          </div>
          <div className="mt-4 grid grid-cols-4 gap-3">
            {(info?.features ?? []).map((feature) => {
              const Icon = FEATURE_ICONS[feature.iconKind] ?? CrownIcon;
              const bg = FEATURE_BG[feature.accent];
              return (
                <div
                  key={feature.key}
                  data-testid="memberbenefits-feature"
                  className="flex flex-col items-center text-center"
                >
                  <span className={`relative inline-flex h-12 w-12 items-center justify-center rounded-full ${bg} text-white shadow-sm`}>
                    <Icon className="h-6 w-6" />
                    {/* 这四张是**营销素材**，当前版本没有对应能力。原来的「续费」
                        按钮点了没反应，而一个会响的按钮比一个诚实的标签更糟。 */}
                    <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-claude-border bg-claude-surface px-1 py-px text-[9px] text-claude-textSecondary dark:border-claude-darkBorder dark:bg-claude-darkSurface dark:text-claude-darkTextSecondary">
                      未接入
                    </span>
                  </span>
                  <div className="mt-2 text-xs font-semibold text-claude-text dark:text-claude-darkText">
                    {feature.title}
                  </div>
                  <div className="mt-0.5 text-[10px] leading-tight text-claude-textSecondary dark:text-claude-darkTextSecondary">
                    {feature.description}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export default MemberBenefitsModal;
