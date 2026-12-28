/**
 * AccountUsageSection —— 「用量明细」区块（自带取数）。
 *
 * 2026-10-03 从已删除的 `components/SettingsPanel/AccountTab.tsx` 搬来，
 * 宿主改为用户中心弹窗（`MemberBenefitsModal`）。拆成独立组件是因为它
 * 自带一整套取数状态（period / breakdownDim / 三态），塞进弹窗会把弹窗顶过
 * 仓库的 500 行软阈值，而且这两块之间没有共享状态。
 *
 * ── 这个界面不许谎报（plan 065 Δ47，本文件的主要价值）────────────────────
 *   「加载中 / 读不到 / 真的没有」三件事必须长得**不一样**。
 *   合成一句的后果很具体：网络抖动被显示成「你没有消耗记录」，
 *   用户以为赠送没到账，去反复重登，而真正的原因没人看得见。
 *
 * ── 数字全部来自服务端账本（ADR-044 D1）─────────────────────────────────
 *   本组件只做格式化与分组，不做任何加减。客户端自算必然与服务端漂移。
 */
import React, { useEffect, useState } from 'react';
import { useDispatch } from 'react-redux';
import { BoltIcon } from '@heroicons/react/24/outline';
import type { AppDispatch } from '../../store';
import {
  fetchOfficialGatewayBalance,
  fetchOfficialGatewayUsage,
} from '../../store/officialGatewayThunks';
import type { OfficialUsage } from '../../store/officialGatewayThunks';
import { formatQuota } from '../../utils/quotaFormat';

/** 服务端的「匿名」哨兵（见 ddn-hub `consumption.js` 的 `ANONYMOUS_SESSION`）。 */
const ANONYMOUS_SESSION_KEY = '(no-session)';

/**
 * 把会话 id 显示成人话（plan 065 G-11）。
 *
 * ⚠️ **绝不能原样透出 `clawdao:ceo:20260901-abc-3`**：
 *   那是内部实现细节，暴露给用户既没意义也让人困惑
 *   （「这串东西是什么」「为什么有两个一样的」）。
 *
 * 取末段做展示，是因为会话 id 的形状是
 * `<用途前缀>:<用途>:<时间戳>-<序号>`，末段是用户真正认得出的那一段。
 * 形状变了就退化成原样显示 —— 宁可难看，不可报错。
 */
function describeSession(sessionId: string): string {
  if (sessionId === ANONYMOUS_SESSION_KEY) return '未标记会话的调用';
  const tail = sessionId.split(':').pop();
  return tail && tail !== sessionId ? `会话 ${tail}` : sessionId;
}

type UsagePeriod = 'day' | 'month';

const AccountUsageSection: React.FC<{
  /** 切 DAO 时它会变 —— 而它**不**翻转「是否已登录」，所以必须单独进依赖。 */
  daoId?: string;
  /** 手动「刷新」的信号量：宿主点一次就 +1，用来强制重跑下面的 effect。 */
  refreshTick: number;
  /** 切周期会不会连带重取余额（弹窗里余额由宿主自己取，这里传 false）。 */
  refetchBalanceOnChange?: boolean;
}> = ({ daoId, refreshTick, refetchBalanceOnChange = false }) => {
  const dispatch = useDispatch<AppDispatch>();

  const [usage, setUsage] = useState<OfficialUsage | null>(null);
  // ⚠️ `usage === null` 一个值扛不住三种语义（plan 065 Δ47）：
  //   没开始取 / 正在取 / 取失败了 / 取到了但是真的没有 —— 全是 null。
  //   所以另开两个状态位，而不是靠 payload 猜。
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageFailed, setUsageFailed] = useState(false);
  const [period, setPeriod] = useState<UsagePeriod>('day');
  /** G-11：消耗明细的切分维度（按模型 / 按会话）。默认按模型 —— 那是旧行为。 */
  const [breakdownDim, setBreakdownDim] = useState<'model' | 'session'>('model');

  // G-11：只给**真的有数据**的那个维度出 tab。
  //
  // ⚠️ 不做「两个 tab 恒在、哪个没数据点进去是空的」：空列表会被读成
  // 「这段时间没有按会话的消耗」，而真相可能是「这个版本的 ddn-hub 还没给这个维度」。
  // 把「读不到」渲染成一个看起来很确定的空列表，正是 plan 065 Δ47 反复在治的病。
  const sessionBuckets = usage?.bySession ?? [];
  const usageDims: Array<'model' | 'session'> = usage
    ? [
        ...(usage.byModel.length > 0 ? [ 'model' as const ] : []),
        ...(sessionBuckets.length > 0 ? [ 'session' as const ] : []),
      ]
    : [];
  // 用户停在「按会话」而那一栏的数据没了（切周期 / 版本错配）⇒ 落回第一个有数据的维度，
  // 而不是给他一个空列表。
  const activeDim = usageDims.includes(breakdownDim) ? breakdownDim : usageDims[0];

  useEffect(() => {
    let cancelled = false;
    setUsageLoading(true);
    void dispatch(fetchOfficialGatewayUsage({ period })).then((action) => {
      if (cancelled) return;
      // rejected = 查不到；fulfilled + null = 真的没登录（thunk 的合法空值）。
      // 两者在界面上必须长得**不一样**，否则用户会把故障当成「没消耗」。
      if (fetchOfficialGatewayUsage.rejected.match(action)) {
        setUsageFailed(true);
        setUsage(null);
      } else {
        setUsageFailed(false);
        setUsage(action.payload ?? null);
      }
      setUsageLoading(false);
    });
    if (refetchBalanceOnChange) void dispatch(fetchOfficialGatewayBalance({}));
    return () => {
      cancelled = true;
    };
    // ⚠️ plan 065 Δ165：**切 DAO 也必须重取**，而它不翻转「是否已登录」。
    //   而 D2 明确「按 DAO 分账」：用量是**分 DAO 的**。
    //   取 `daoId` 这个**原始值**而不是整个 session 对象：
    //   后者每次渲染都是新对象，会把 effect 变成「每次渲染都打一次」。
  }, [dispatch, daoId, period, refreshTick, refetchBalanceOnChange]);

  return (
    <div
      data-testid="memberbenefits-usage"
      className="mx-5 mt-3 rounded-xl border border-claude-border bg-claude-surface p-4 dark:border-claude-darkBorder dark:bg-claude-darkSurface"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-semibold text-claude-text dark:text-claude-darkText">用量明细</div>
        <div className="flex items-center gap-1 text-xs">
          {([ 'day', 'month' ] as UsagePeriod[]).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPeriod(p)}
              className={`rounded-md px-2.5 py-1 transition-colors ${
                period === p
                  ? 'bg-claude-accent/10 text-claude-accent'
                  : 'text-claude-textSecondary hover:text-claude-text dark:text-claude-darkTextSecondary dark:hover:text-claude-darkText'
              }`}
            >
              {p === 'day' ? '今天' : '本月'}
            </button>
          ))}
        </div>
      </div>

      {usageFailed ? (
        // ⚠️ 与下面的「暂无用量数据」**必须是两句话**（plan 065 Δ47）。
        //   「暂无用量数据」= 你这个周期没消耗；「加载失败」= 我没查出来。
        //   合成一句的话，用户看到「没数据」会以为赠送没到账，
        //   于是反复重登 —— 而真正的原因（网络 / token 过期 / 500）没人看得见。
        <p
          className="mt-3 text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary"
          data-testid="memberbenefits-usage-error"
        >
          用量加载失败，没查出来 —— 不等于「没有用量」。点「刷新」重试。
        </p>
      ) : usageLoading ? (
        <p
          className="mt-3 text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary"
          data-testid="memberbenefits-usage-loading"
        >
          正在读取用量…
        </p>
      ) : !usage ? (
        // 「没登录到 ddn-hub」是合法空值，与「读到了且确实为零」同一句话是安全的。
        <p
          className="mt-3 text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary"
          data-testid="memberbenefits-usage-empty"
        >
          暂无用量数据。
        </p>
      ) : (
        <>
          <p className="mt-3 flex items-center gap-2 text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
            <BoltIcon className="h-4 w-4" />
            共消耗{' '}
            {/* ⚠️ Δ71：`tokens === null` 是「读不到」，显示「—」。
                原来数据层 `?? 0` 把它变成 0，于是这里对外宣称「共消耗 0 算力」——
                而真相是「我们没读出来」。 */}
            <span className="font-semibold text-claude-text dark:text-claude-darkText">
              {usage.tokens == null ? '—' : formatQuota(usage.tokens)}
            </span>{' '}
            算力
          </p>
          {/* plan 065 G-11：按模型 / 按会话 两种切法。
              刻意用**同一个**列表结构渲染两个维度 ——
              两套几乎一样的 JSX 迟早只改一处，而「按会话」的排序/截断规则
              和「按模型」并没有本质区别。

              ⚠️ `usage?.bySession ?? []` 而不是 `usage.bySession`：
              客户端与 ddn-hub 是**两个独立发版的仓**（plan 065 Δ66 原话），
              新客户端打到旧服务端时响应里**根本没有** bySession 这个键。
              直接 `.length` 会让整个区块在渲染期抛错 ——
              而「看不到会话明细」只该是「少一栏」，不是「白屏」。

              ⚠️ 而 `usage` 是**组件本地 state**、不走持久化，
              所以这里不会是「读到旧存档」，只有两种可能：
              版本错配，或测试夹具形状陈旧。两者都该在这里兜住。*/}
          {usageDims.length > 0 && (
            <>
              {usageDims.length > 1 && (
                <div className="mt-3 flex gap-1" role="tablist" aria-label="消耗明细维度">
                  {usageDims.map((dim) => (
                    <button
                      key={dim}
                      type="button"
                      role="tab"
                      aria-selected={activeDim === dim}
                      onClick={() => setBreakdownDim(dim)}
                      className={[
                        'rounded px-2 py-0.5 text-xs transition-colors',
                        activeDim === dim
                          ? 'bg-claude-surfaceInset text-claude-text'
                          : 'text-claude-textSecondary hover:text-claude-text',
                      ].join(' ')}
                    >
                      {dim === 'model' ? '按模型' : '按会话'}
                    </button>
                  ))}
                </div>
              )}
              <ul className="mt-2 space-y-1.5">
                {activeDim === 'model'
                  ? usage.byModel.map((m) => (
                    <li key={m.modelKey} className="flex items-center justify-between text-xs">
                      <span className="truncate text-claude-text dark:text-claude-darkText">{m.modelKey}</span>
                      <span className="shrink-0 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                        {formatQuota(m.tokens)}
                      </span>
                    </li>
                  ))
                  : sessionBuckets.map((sess) => (
                    <li key={sess.sessionId} className="flex items-center justify-between text-xs">
                      <span className="truncate text-claude-text dark:text-claude-darkText">
                        {describeSession(sess.sessionId)}
                      </span>
                      <span className="shrink-0 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                        {formatQuota(sess.tokens)}
                      </span>
                    </li>
                  ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
};

export default AccountUsageSection;
