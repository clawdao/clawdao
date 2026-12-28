/**
 * OfficialGatewaySwitch — 设置 → 模型管理 的「全部使用官方算力」总开关。
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ9 (E-3), ADR-043 / ADR-045.
 *
 * 这是用户明确要的那个「一次设置全部切换」：一个开关同时改掉
 * LLM 当前模型 + 每一个 AI 员工的 provider。原子性由
 * `setOfficialGatewayMode` 保证（见 store/officialGatewayMode.ts），
 * 本组件只负责「读状态 → 发一个 action → 把结果说清楚」。
 *
 * UX 取舍（面向用户要简单直观）：
 *   - 默认**关闭**。用户没主动开就不该开始消耗平台额度。
 *   - 一句话说清「开了会发生什么」，不堆参数。
 *   - 失败时把原因显示在开关下方，而不是弹一个 toast 了事 ——
 *     「我的员工没换过去」这种问题必须当场可见。
 *   - 没登录 = 用不了，所以登录按钮直接长在这里，不让用户去别处找
 *     「账号」入口。登录走 `useDdnHubAccountSession`，回调落盘后
 *     登录态与失败原因自动刷新（登录态翻转还会解锁一次目录重试）。
 *
 * @module components/model-management/OfficialGatewaySwitch
 */
import React, { useEffect, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch } from '../../store';
import type { RootState } from '../../store';
import {
  ensureOfficialGatewayEntry,
  setOfficialGatewayEnabled,
  fetchOfficialGatewayBalance,
  syncOfficialGatewayCatalog,
} from '../../store/officialGatewayThunks';
import { pickBalanceError } from '../../store/officialGatewaySlice';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm';
// ⭐ v1.0.33 / fix-13：与「使用自定义算力」共用一个 radio group（单一机制）。
import { COMPUTE_SOURCE_RADIO_NAME } from './computeSource';
// Δ168：额度归因与药丸 /「我的权益」共用**同一个**函数（§10 单一机制）。
// Δ170：额度格式化/归因是共享纯函数，从 `utils/` 取（不再从聊天组件 import）。
import { quotaShortfall, quotaShortfallKind, formatQuota, formatExpiryDate } from '../../utils/quotaFormat';
import { useDdnHubAccountSession } from '../../hooks/useDdnHubAccountSession';

export interface OfficialGatewaySwitchProps {
  /**
   * `card`（默认）= 自带边框底色的独立卡片，用于设置页。
   * `embedded` = 只输出内容，由外层容器决定外观，用于首启向导里
   *   「官方算力 / 自有 Key」并列的选项卡。
   *
   * 只有外观不同 —— 开关逻辑、状态文案、登录入口**完全同一份**。
   * 拆成两个组件就等于两套开关，早晚漂移。
   *
   * ⭐ v1.0.33 / fix-13：控件形态按 variant 分（**同一份逻辑、两种外观**）：
   *   · `card`     → **radio**（与「使用自定义算力」同属一个 radio group，
   *                  见 `computeSource.ts`）⇒ 用户诉求「两个开关不能并存」。
   *                  radio 点不掉 ⇒ 想离开官方算力请选「使用自定义算力」
   *                  （那会真正把官方算力关掉，含员工绑定回滚）。
   *   · `embedded` → **checkbox**（首启向导里它旁边是「自有 Key」那个 tab，
   *                  不是同一个 radio group；向导里用户需要能随手关掉）。
   */
  variant?: 'card' | 'embedded';
}

export const OfficialGatewaySwitch: React.FC<OfficialGatewaySwitchProps> = ({ variant = 'card' }) => {
  const dispatch = useDispatch<AppDispatch>();
  const { loggedIn, login, loginError } = useDdnHubAccountSession();

  const entry = useSelector(
    (state: RootState) => state.model.entries.find((e) => e.id === OFFICIAL_GATEWAY_ENTRY_ID),
  );
  // "开启中" 的判定用 activeModelIds 而不是 entry.enabled：前者才是
  // 「实际生效了」的真相，entry.enabled 只表示条目可用。
  const activeLlmId = useSelector((state: RootState) => state.model.activeModelIds.llm);
  const employees = useSelector((state: RootState) => state.employee.items);
  const balance = useSelector((state: RootState) => state.officialGateway.balance);
  // ⚠️ plan 065 Δ168：这两个**必须**读 —— 少了它们，本组件无法区分
  //   「还没取到」与「取数失败」，于是把两者都说成「读取中」（并附一句
  //   「不影响使用」那个谎报）。AccountTab 两个都读、药丸读 status。
  const balanceStatus = useSelector((state: RootState) => state.officialGateway.status);
  // ⚠️ 2026-10-16：这个变量**一直叫** balanceError，界面文案也是
  //   「余额读取失败{balanceError}」—— 但它读的其实是 `.error`，
  //   也就是那句无诊断价值的兜底「无法读取算力余额」。
  //   thunk 里 `recordBalanceError()` 记下的**具体原因**在
  //   `.balanceError` 里，而那个字段**零消费者**。
  //   换句话说：这行代码「看起来」已经接上了具体原因，实际没有 ——
  //   变量名会骗人，判据只能落在**读的是哪个字段**上。
  const balanceError = useSelector((state: RootState) =>
    pickBalanceError(state.officialGateway),
  );
  // 目录同步失败原因。上线阻塞项（白名单未配 → 服务端 fail-closed 全 503）
  // 必须在设置页当场可见，而不是等用户发第一条消息才发现。
  const syncReason = useSelector((state: RootState) => state.officialGateway.syncReason);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isOn = activeLlmId === OFFICIAL_GATEWAY_ENTRY_ID;
  const ready = Boolean(entry);

  // 条目可能还没初始化（首帧 / 启动 thunk 未跑），先补上再谈开关。
  useEffect(() => {
    if (!entry) {
      void dispatch(ensureOfficialGatewayEntry());
    }
  }, [dispatch, entry]);

  // 上次目录同步失败时，打开这个页面就重试一次。
  // 典型场景：首启时还没登录 / 运营刚配上白名单 —— 不该逼用户重启应用。
  //
  // ⚠️ plan 065 Δ176 更正下面这段注释的前提：它原来写着
  //   「没登录时的失败原因**必然**是 `no-api-key`」——
  //   而 `fetchOfficialModels` 的无 token 分支**当时不返回 `reason`** ⇒
  //   slice 落成 `null` ⇒ 守卫里的 `!syncReason` 恒成立 ⇒
  //   **下面这套解锁机制从来没执行过**（首启未登录 → 登录 → 模型下拉一直空着）。
  //   Δ176 给那个分支补上了 `reason: 'no-api-key'`，机制才真的通。
  //   ⚠️ 也就是说：这套机制是**写好了、接线漏了**，不是「本来就该工作」。
  //   删任何一个环节（`retriedRef` 的重置、翻转监听、或那个 reason）都会
  //   让它重新变成死代码 —— 守卫见 `gatewaySyncReasonOnLoggedOut.test.ts`。
  const retriedRef = useRef(false);
  const lastLoggedInRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (lastLoggedInRef.current !== null && lastLoggedInRef.current !== loggedIn) {
      retriedRef.current = false;
    }
    lastLoggedInRef.current = loggedIn;

    if (!ready || !syncReason || retriedRef.current) return;
    retriedRef.current = true;
    void dispatch(syncOfficialGatewayCatalog());
  }, [dispatch, ready, syncReason, loggedIn]);

  // 只在开启时轮询余额：关闭时用户根本用不到算力，没必要发请求。
  useEffect(() => {
    if (!isOn) return;
    void dispatch(fetchOfficialGatewayBalance({}));
    const timer = setInterval(() => {
      void dispatch(fetchOfficialGatewayBalance({}));
    }, 60_000);
    return () => clearInterval(timer);
  }, [dispatch, isOn]);

  // ⚠️ plan 065 Δ169：**登录后、开关关闭时**也要取一次余额。
  //
  //   上面那个 effect 的理由是「只有开启才用得到算力」，那是对的 ——
  //   但它漏了另一件事：用户刚注册完，**登录 CTA 立刻就消失了**，
  //   于是没有任何界面告诉他「你刚拿到多少、什么时候没了」。
  //   两处承诺文案（首启向导 / 登录 CTA）只说「赠送 100 万算力」，
  //   而额度数量与有效期**都是服务端环境变量**
  //   （ENTITLEMENT_FREE_GIFT_TOKENS / ..._VALIDITY_DAYS）
  //   ⇒ 数量写死会漂，且**有效期只字未提**：
  //     Δ167 刚让界面在到期时明确说「额度已过期」，
  //     而到期被告知、**起点没被告知**。
  //
  //   ⇒ 这里把「承诺」换成「事实」：显示**真实**的剩余与到期日。
  //   ⭐ 刻意**只取一次、不轮询**（理由与上面那个不同，见各自动effect的注释）。
  //   ⭐ 也不在本地拿 expiresAt 比时间算剩余天数 —— 判据只读服务端字段
  //     （Δ167 立的那条，两仓独立发版 + 运营可改 env）。
  useEffect(() => {
    if (!loggedIn || isOn) return;
    void dispatch(fetchOfficialGatewayBalance({}));
  }, [dispatch, loggedIn, isOn]);

  const handleToggle = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await dispatch(setOfficialGatewayEnabled(next)).unwrap();
    } catch (e) {
      setError(e instanceof Error ? e.message : '切换失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  // 员工数从 0 开始时不要报「已切换 0 个员工」——那是在说废话。
  const employeeCount = employees.length;

  return (
    <div className={variant === 'card' ? 'p-4 rounded-lg bg-claude-surface border border-claude-border' : ''}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          {variant === 'card' && (
            <h3 className="text-sm font-medium text-claude-text">使用亿检链官方算力</h3>
          )}
          <p className={`text-xs text-claude-textSecondary leading-relaxed ${variant === 'card' ? 'mt-1' : ''}`}>
            {variant === 'card'
              ? '选它表示「聊天和所有 AI 员工都用亿检链官方提供的模型额度」，不用再配置自己的 API Key。'
                + '想回到自己的模型，选下面的「使用自定义算力」即可。'
              : '打开后，聊天和所有 AI 员工都改用亿检链官方提供的模型额度，'
                + '不用再配置自己的 API Key。关闭后会恢复成你原来的设置。'}
          </p>
        </div>

        <label className="flex items-center gap-2 cursor-pointer shrink-0">
          {/* ⭐ v1.0.33 / fix-13：设置页上是 **radio**，与「使用自定义算力」
              同属一个 radio group（`computeSource.ts`）⇒ 两个开关**不能并存**。
              radio 不可再点掉 ⇒ 「关掉官方算力」这条路只剩「选自定义算力」
              （那会真正关掉它，路由到 `setOfficialGatewayEnabled(false)`）。
              首启向导（embedded）里它旁边是 tab，不是 radio group ⇒ 那里仍是 checkbox。 */}
          {variant === 'card' ? (
            <input
              type="radio"
              name={COMPUTE_SOURCE_RADIO_NAME}
              value="official"
              checked={isOn}
              disabled={!ready || busy || !loggedIn}
              onChange={() => void handleToggle(true)}
              aria-label="使用亿检链官方算力"
              className="w-4 h-4 accent-claude-accent disabled:opacity-50"
            />
          ) : (
            <input
              type="checkbox"
              checked={isOn}
              disabled={!ready || busy || !loggedIn}
              onChange={(e) => void handleToggle(e.target.checked)}
              aria-label="使用亿检链官方算力"
              className="w-4 h-4 rounded accent-claude-accent disabled:opacity-50"
            />
          )}
          <span className="text-sm text-claude-textSecondary">
            {busy ? '切换中…' : isOn ? '已开启' : '已关闭'}
          </span>
        </label>
      </div>

      {/* 没登录 = 用不了。这是进入官方算力的唯一门槛，所以给它一个
          明确的动作按钮，而不是让用户去别处找「账号」入口。 */}
      {!loggedIn && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-sky-500/8 border border-sky-500/20 px-3 py-2.5">
          <p className="flex-1 min-w-[12rem] text-xs leading-relaxed text-claude-textSecondary">
            登录亿检链账号即可使用官方算力，新账号还赠送 100 万算力。
          </p>
          <button
            type="button"
            onClick={() => void login()}
            className="shrink-0 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-sky-700"
          >
            登录 / 注册
          </button>
        </div>
      )}

      {loginError && <p className="mt-2 text-xs text-red-500">{loginError}</p>}

      {/* 状态行：只说当前事实，不预告、不解释实现 */}
      <div className="mt-3 text-xs text-claude-textSecondary space-y-1">
        {!ready && <p>官方算力正在初始化，请稍候…</p>}

        {ready && !loggedIn && (
          <p>登录后即可使用；也可以继续用你自己的 API Key。</p>
        )}

        {ready && loggedIn && syncReason === 'gateway-unavailable' && (
          <p className="text-amber-600">
            官方算力当前不可用（平台侧问题，你的设置正常）。
            可先用自有 API Key，或稍后重试。
          </p>
        )}

        {ready && loggedIn && syncReason === 'gateway-not-in-rollout' && (
          <p className="text-amber-600">
            你的组织还没开放官方算力（不是设置问题，开放后自动生效）。
            着急的话可先用自有 API Key。
          </p>
        )}

        {ready && loggedIn && syncReason === 'model-not-allowed' && (
          <p className="text-amber-600">
            当前模型不在官方算力支持的范围内，联网获取模型列表后可重新选择。
          </p>
        )}

        {/* ⚠️ plan 065 Δ175：下面两条是**补上缺口**的 —— `syncReason` 有 14 个值，
            组件原来只写了 3 条分支，其余到达这儿**静默丢弃**。
            缺口里最要命的是这两个： */}
        {ready && loggedIn && syncReason === 'account-disabled' && (
          /* 平台**主动停用**了账号（Δ42 / 需求 D）。
             ⚠️ 绝不能并进上面的「平台侧问题」那条 —— 那说的是「你的设置正常」，
               而停用是**平台做了个决定**，两者的用户动作完全不同。
               `GATEWAY_BUBBLE_COPY['account-disabled']` 是 Δ143 专门为它写的，
               写好了却一直没有任何界面读它。 */
          <p className="text-amber-600">
            该账号已被停用，官方算力无法使用。请联系客服了解详情。
          </p>
        )}

        {ready && loggedIn && syncReason === 'no-api-key' && (
          /* **已登录**但凭证无效/过期（Δ68 查实吊销/过期/不存在都收敛成
             `invalid_api_key`）。组件原有的 `!loggedIn` 分支覆盖不到这一格 ——
             用户确实登录着，让他去「登录 / 注册」是死路。
             与 Δ143 的 `GATEWAY_BUBBLE_COPY['no-api-key']` 同一口径：
             「无效」与「未配置」两面都要覆盖，同一个补救动作。 */
          <p className="text-amber-600">
            访问凭证无效或已过期，请重新登录亿检链账号后继续。
          </p>
        )}

        {ready && loggedIn && isOn && balance && (
          <p>
            剩余{' '}
            {/* Δ70：读不到时显示「—」。原来直接 `balance.available.toLocaleString()`，
                null 会在渲染期抛 TypeError（toLocaleString 不是 null 的方法）。 */}
            <span className="font-medium text-claude-text">
              {balance.available == null ? '—' : balance.available.toLocaleString('zh-CN')}
            </span>{' '}
            算力
            {/* ⚠️ plan 065 Δ168：归因与药丸 /「我的权益」**同一句话**。
                原来这里只显示「剩余 0 算力」—— 0 是真的，但另两个出口会说
                「额度已过期」/「额度已到期」⇒ 同一个数据三处三种说法，
                用户只会认为其中一处是 bug。判据走**同一个**函数。 */}
            {balance.available != null && balance.available <= 0 && (
              <> · {quotaShortfall(balance).label}</>
            )}
            {balance.nextExpiry && (
              <>
                {/* ⚠️ plan 065 Δ297：原先这里是 `new Date(balance.nextExpiry).toLocaleDateString('zh-CN')`
                    —— 与本仓另外两处（AccountTab / MemberBenefitsModal）**各写一遍**。
                    后果不只是重复：`formatExpiryDate` 对**非法时刻**回 `—`，
                    而 `new Date('不是时刻').toLocaleDateString()` 渲染成 **"Invalid Date"**
                    直接摆到用户脸上（Δ70「读不到 ≠ 0」的同一族，此处读不到会变成最糟的一种显示）。
                    §10 单一机制：到期日一律走共享函数。 */}
                {' '}· 最近一笔 {formatExpiryDate(balance.nextExpiry)} 到期
              </>
            )}
            {balance.dailyCap != null && balance.dailyCap > 0
              /* ⭐ v1.0.40 / plan 196 P1-5 —— 过期时不再显示「今日 X / Y」。
                 服务端口径：额度过期后 precheck 直接 402，日上限不再有意义；
                 与「剩余 0 · 额度已过期」并排显示会被读成「今天还能用 20 万」。
                 判据与用户中心弹窗**同一条**（`quotaShortfall(balance).kind`）。 */
              && !(
                balance.available != null
                && balance.available <= 0
                && quotaShortfall(balance).kind === 'expired'
              ) && (
              /* Δ78：同上一处。原来 `balance.dailyUsed?.toLocaleString('zh-CN') ?? 0`
                 把「读不到」显示成「今日 0」。与本文件上面 `available` 的
                 `== null ? '—' :` 保持同一套三档，不新造第四种写法。 */
              <> · 今日 {balance.dailyUsed == null ? '—' : balance.dailyUsed.toLocaleString('zh-CN')} / {balance.dailyCap.toLocaleString('zh-CN')}</>
            )}
          </p>
        )}

        {/* ⚠️ plan 065 Δ168：这一支原先只有一句话
            「算力余额读取中…（不影响使用）」，而它对 `status === 'error'`
            也照出 —— **两句都是错的**：
              ① 「读取中」：没有请求在飞，它已经失败了。用户会等一个不会来的数。
              ② 「不影响使用」：这是**保证**，而余额读不到恰恰可能意味着
                 服务端额度为 0、下一句话就会被 402 拒。
            ⇒ 读 `status` / `error`（AccountTab 两个都读、药丸读 status），
              失败就说失败。与 AccountTab 同一句措辞（单一机制）。 */}
        {ready && loggedIn && isOn && !balance && balanceStatus === 'error' && (
          <p className="text-amber-600">
            余额读取失败{balanceError ? `：${balanceError}` : ''}。
            这不代表你还有额度 —— 能不能用要以服务端账本为准。
          </p>
        )}

        {ready && loggedIn && isOn && !balance && balanceStatus !== 'error' && (
          <p>算力余额读取中…</p>
        )}

        {ready && loggedIn && !isOn && (
          <p>
            当前使用你自己的 API Key。
            {employeeCount > 0 && ` ${employeeCount} 个 AI 员工的模型设置不会被改动。`}
          </p>
        )}

        {/* ⚠️ plan 065 Δ169：登录后把「赠送」从**承诺**变成**事实**。
            登录 CTA 消失的那一刻，恰好也是用户最想知道「它什么时候没了」的时刻，
            而那一刻界面上什么都没说。数字走 `formatQuota`、到期与否走
            `quotaShortfallKind` —— 与药丸 /「我的权益」**同一份机制**（§10）。 */}
        {ready && loggedIn && !isOn && balance && (
          <p>
            你的官方算力额度：剩余算力{' '}
            <span className="font-medium text-claude-text">
              {balance.available == null ? '—' : formatQuota(balance.available)}
            </span>
            {balance.nextExpiry ? (
              /* 同上：走共享的 `formatExpiryDate`，不再就地 new Date（Δ297）。 */
              <> · 有效期至 {formatExpiryDate(balance.nextExpiry)}</>
            ) : quotaShortfallKind(balance) === 'expired' ? (
              // ⚠️ 到期了就不能说「有效期至」—— 那是把过期说成还有效（Δ70 同一族）。
              <> · 已到期</>
            ) : null}
          </p>
        )}

        {/* ⚠️ 2026-10-18：Δ275 那条「官方算力暂不透传工具，AI 员工会退回纯对话」
            的提示已被**整段删除**，因为它描述的事实已经不成立 ——
            网关链路现在**透传工具**。留着它比没有更糟：它会让一个能力完好的
            员工看起来像坏掉了，用户据此去关开关、换 Key（一次纯粹的自伤）。

            ⚠️ 为什么必须**整段删**而不是改写成「暂不透传」之类的措辞：
            一个过期的告警和一条正确的告警在界面上**长得一模一样** ——
            用户无法区分「工具真的坏了」与「这句文案没跟上」，
            而这两种情况的应对恰好相反。宁可少说一句，不可说错一句。

            ⭐ 这同时也是本文件里那条纪律的反面教材：Δ275 要求
            「已知的能力缺口必须当场可见」，成立的前提是**它真的是缺口**；
            缺口被补上之后，同一条纪律要求的是**立刻撤掉**，否则它会变成
            一个自指的谎报。判据始终是「这句话现在还成立吗」，不是
            「我们当初为什么加上它」。 */}

        {error && <p className="text-red-500">{error}</p>}

      </div>
    </div>
  );
};
