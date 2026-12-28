/**
 * OfficialQuotaPill — 官方算力余量药丸（E-2）。
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ9 (E-2), ADR-044 (计量口径).
 *
 * ── 为什么放在 pill 行而不是新造一个顶栏 ────────────────────────────────
 * 同一行里已经有 `PlanStrip` / `TokenUsageStrip` / `SessionVolumePill`，
 * 它们都是「和这次对话直接相关的余量」。算力余量属于同一类，
 * 另起一个全局顶栏等于把同类信息拆到两处（coding-standards §10 单一机制），
 * 用户的视线也要多跑一趟。
 *
 * ── 只在官方算力生效时出现 ────────────────────────────────────────────
 * 用户用自己的 API Key 时，算力余量与他无关 —— 常驻显示就是噪音。
 * 未开启 → 返回 null，不占任何空间（与 `SessionVolumePill` 一致）。
 *
 * ── 数字来自服务端账本，不在客户端自算 ────────────────────────────────
 * 客户端只做格式化（100.5 万），不做任何加减。避免出现「客户端显示还有
 * 额度但网关已拒绝」的 R-2 信任崩塌。取不到就显示"读取中"而不是猜。
 *
 * @module components/chat/OfficialQuotaPill
 */

import React, { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { BoltIcon } from '@heroicons/react/24/outline';
import type { AppDispatch } from '../../store';
import type { RootState } from '../../store';
import { fetchOfficialGatewayBalance } from '../../store/officialGatewayThunks';
import { clearBalance } from '../../store/officialGatewaySlice';
import { ACCOUNT_SESSION_CHANGED_EVENT } from '../../services/accountBridge';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm';
// ⚠️ plan 065 Δ170：额度格式化与归因是**共享的纯函数**，住在 `utils/` ——
//   它们原先住在本组件文件里，于是设置页（AccountTab）与模型管理（OfficialGatewaySwitch）
//   只能**从聊天组件 import 工具**。那不是「复用」，是「散落」：
//   工具跟着组件的渲染需求走，改组件会顺手改到别的页面的数字格式。
import { formatQuota, quotaShortfall, dailyCapReached, dailyCapRatio, DAILY_CAP_WARN_RATIO, expiryWarning } from '../../utils/quotaFormat';

export interface OfficialQuotaPillProps {
  /** 点击药丸时打开「我的权益」。省略则药丸不可点击（纯展示）。 */
  onOpenEntitlements?: () => void;
}


/** 余量比例分档：≥40% 绿 / ≥10% 琥珀 / <10% 红。 */
const TONE_OK = 'text-claude-textSecondary';
const TONE_LOW = 'text-amber-600';
const TONE_EMPTY = 'text-red-500';

const POLL_INTERVAL_MS = 60_000;

/**
 * ⚠️ Δ95：轮询**只是兜底**，它撑不住「刚聊完就看到扣减」这件事。
 *
 * 60 秒的轮询间隔意味着：一个用户连着问了几轮、算力已经扣掉了，
 * 药丸上的数字和**颜色档位**最多还能旧一分钟。
 * 最刺眼的是**快烧完**的时候 —— 他刚用掉最后一点，药丸还是绿的，
 * 于是再点一次、被网关拒一次，才知道额度没了。
 * 那个药丸是这条链路上唯一的成本表，**在交易发生后 60 秒内它不更新**是不合适的。
 *
 * 所以额外挂一个信号：**助手消息落库**（= 一次消耗已经发生并结账）。
 * 这里刻意**不**从聊天回合的 `finally` 里 dispatch ——
 * 那会让 `useCeoChat` 反向依赖 gateway 的 store，是一条难拆的耦合；
 * 而药丸本来就挂在 store 上，多选一个字段是它自己的事。
 *
 * 判据用「最后一条消息是**助手**消息」而不是「消息数变了」：
 * 用户发问也会让消息数 +1，而那会儿**还没扣钱**（扣钱发生在回复落账时）。
 * 只在助手消息出现后刷新，一次回合正好一次请求。
 *
 * ⚠️ **这里读的是 `state.ceoChat.messages`**，而 `chatSession`（统一 slice）
 *   挂在**另一个键**上、受 `CLAWDAO_CHAT_UNIFIED=1` 控制。
 *   现状是安全的：该 flag **默认关闭**、本仓没有任何地方打开它，
 *   且 `store/index.ts` 的注释写明「legacy slices 在 stage 5 退役它们之前
 *   仍是 source of truth」。仓里也还没有尊重 `isUnified()` 的消息源选择器。
 *   ⇒ 刻意**不**在这里读 flag：迁移还没开始，在一个组件里先行感知
 *   正是「漂移」。
 *   **但做 stage 5 的人必须知道：本组件要跟着改。**
 *   漏改的后果是**静默**的 —— 不会报错，只是刷新悄悄不发生了。
 */


export const OfficialQuotaPill: React.FC<OfficialQuotaPillProps> = ({ onOpenEntitlements }) => {
  const dispatch = useDispatch<AppDispatch>();
  const isOn = useSelector((state: RootState) => state.model.activeModelIds.llm === OFFICIAL_GATEWAY_ENTRY_ID);
  const balance = useSelector((state: RootState) => state.officialGateway.balance);
  const status = useSelector((state: RootState) => state.officialGateway.status);
  // Δ95：只在**最后一条是助手消息**时才非空 —— 见上面那段说明。
  // 用字符串而不是对象/数组：每次渲染都是同一个值，不会把 effect 反复触发。
  const settledTurnKey = useSelector((state: RootState) => {
    const msgs = state.ceoChat?.messages;
    const last = msgs && msgs.length ? msgs[msgs.length - 1] : null;
    return last && last.role === 'ceo' ? last.id : null;
  });

  // 只在开启时轮询。关闭时这个药丸根本不渲染，也就不该发请求。
  useEffect(() => {
    if (!isOn) return;
    void dispatch(fetchOfficialGatewayBalance({}));
    const timer = setInterval(() => {
      void dispatch(fetchOfficialGatewayBalance({}));
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [dispatch, isOn]);

  // Δ95：一次回合结账后立刻刷一次，不等下一个 60 秒轮询。
  //
  // ⚠️⚠️ Δ160 更正 Δ95 留下的那句括号 —— 它是**反的**：
  //   原写「被闸门拒掉的请求照样会扣日 cap、也会让余额变化」。
  //   查实：请求在 `precheckQuota` 就被拒，`record()` 根本没被调到
  //   （`completions()` 的 try 块在白名单闸门就结束，`record()` 定义在其后、
  //   只在上游返回 usage 之后调用）⇒ **被拒的请求一分钱都不扣**。
  //   那条注释会让人以为「轮询是为了兜被拒请求的扣减」，
  //   进而做出错误的优化判断（例如把轮询删掉、或再加一条多余的刷新）。
  //
  // 轮询真正要兜的是**时间线自己会改的那两个数** —— 它们都不需要用户聊天：
  //   ① 「今日已用」跨日归零：`getDailyUsage` 的窗口由 `zonedDayWindowFrom(now)`
  //      现算，日界一过就变成 0，**账本里一行新数据都没有**。
  //      ⭐ 只靠「回合结账后刷新」的话，一个隔夜没聊天的用户会**整天**看见
  //        昨天的「今日已用」，药丸可能一直卡在琥珀档。
  //   ② 赠送到期后不再计入 `available`：`listUsableBalances` 的 where 带
  //      `expiresAt >= now`，到点即失效，同样不需要任何新写入。
  //
  // 服务端侧那两条性质已由 e2e 钉住（`officialGatewayChat.e2e.test.js` 的
  // 「Δ160 被早退闸门拒掉的请求不得在账本留下任何痕迹」），两边说法一致。
  useEffect(() => {
    if (!isOn || !settledTurnKey) return;
    void dispatch(fetchOfficialGatewayBalance({}));
  }, [dispatch, isOn, settledTurnKey]);

  // ⚠️ plan 065 Δ164：登录/登出那一刻必须立刻处理余额，而且是**先清再重取**。
  //
  //   ① 为什么要有这个触发：登录前 `fetchOfficialGatewayBalance` 在没有 token 时
  //     **直接返回 `null`、连请求都不发**（既有守卫钉着），所以登录前 `balance` 恒为 null。
  //     而其余三个触发（挂载 / 回合结账 / 60 秒轮询）**没有一个在登录时触发**
  //     ⇒ 用户刚拿到 100 万算力，药丸上还是「读不到」，最多要等 60 秒。
  //     那是整条漏斗上最不该慢的一步：产品刚要求他登录领额度。
  //
  //   ② 为什么是「先清再重取」而不是「只重取」：slice 对 `null` 的处理是**刻意**
  //     保留旧值的（「读不到时旧数字比没数字有用」）。那个理由对**网络失败**成立，
  //     对**没有凭证**不成立 —— 后者不是「读不到这个账号的额度」，
  //     而是「**这个账号根本不存在**」。
  //     登出时那次重取拿回的正是 `null` ⇒ 旧值被永久保留
  //     ⇒ **上一个账号的算力与额度明细一直留在屏幕上**。
  //     （`App.tsx` 的 `handleClearAccount` 只清了 accountBridge；
  //       `officialGatewaySlice` 里那个 `clearBalance` 一度是**零派发点**的死 action。）
  //
  //     先清再重取让两种情况落在**同一条不变式**上：
  //     屏幕上永远是**当前账号**的数。登录 → 重取新账号的；登出 → 重取拿回 null，
  //     两种都正确，中间那一帧也绝不会露出上一个账号的数。
  //
  //   ③ 这个事件在**切 DAO / 刷新会话**时也会广播（`persistSession` 是唯一写入口），
  //     那些场合先清再重取同样是安全方向。
  useEffect(() => {
    if (!isOn) return;
    const onSessionChanged = () => {
      dispatch(clearBalance());
      void dispatch(fetchOfficialGatewayBalance({}));
    };
    window.addEventListener(ACCOUNT_SESSION_CHANGED_EVENT, onSessionChanged);
    return () => window.removeEventListener(ACCOUNT_SESSION_CHANGED_EVENT, onSessionChanged);
  }, [dispatch, isOn]);

  if (!isOn) return null;

  // 三档：读不到 → 中性（别用红色制造虚假紧迫感）；用完 → 红；
  // 余额还有但今日额度快打满 → 琥珀（今天就可能被拒，值得提前说）。
  //
  // ⚠️ plan 065 Δ70：「读不到」有**两个**来源，都必须落进中性档：
  //   ① 整个 balance 还没拿到（`!balance`，原来就处理了）
  //   ② balance 拿到了、但 `available` 是 `null` —— 响应里没有这个字段
  //      （两仓独立发版，`available` 形状一变就会这样）
  // 之前 ② 被数据层压成了 0，于是走到 TONE_EMPTY 红色「算力已用完」——
  // 正好把这一档的设计意图废掉。判据统一写成 `available == null`。
  const available = balance?.available ?? null;
  // ⚠️ plan 065 Δ297（G-d「<3 天」那一半）：临期也是**够不着就出事**的一档。
  //   `nextExpiry` 为 null 表示「没有会到期的额度」，不是「今天到期」⇒ 判据返回
  //   `urgent: false`，绝不凭空造出紧迫感（Δ70 同一条铁律）。
  const expiry = expiryWarning(balance);
  let tone = TONE_OK;
  if (balance) {
    if (available != null && available <= 0) {
      tone = TONE_EMPTY;
    } else if (
      // ⚠️ plan 065 Δ258：这里**不**用「预警谓词」，而用「≥ 同一阈值」。
      //   二者差在 ratio ≥ 1 那档：余额还有、今日已用满时，文案会说
      //   「今日算力已用完」，而配色**仍应是琥珀** ——
      //   若这里也要求 ratio < 1，「已用完」那颗药丸会变回灰色。
      available != null
      && (dailyCapRatio(balance) ?? 0) >= DAILY_CAP_WARN_RATIO
    ) {
      tone = TONE_LOW;
    } else if (available != null && available > 0 && expiry.urgent) {
      // 余额还有、今日也没被挡，但 7 天赠送快到期了 ⇒ 同样值得提前说。
      //   只在 `available > 0` 时判：余额那三档（用完/过期/从来没有）各有各的
      //   专属文案，把临期混进去只会稀释它们（Δ167.2 刚把三档拆开）。
      tone = TONE_LOW;
    }
  }

  // ⚠️ plan 065 Δ167.2：`available <= 0` 有**三种**截然不同的成因，
  // 而三种的补救完全不同，说同一句话就是谎报：
  //   ① 有 `exhausted` 条目 → 确实用掉了 ⇒ 「算力已用完」（旧文案，续期是对它的补救）
  //   ② 有 `expired`   条目 → 7 天赠送**过期**了，用户一次都没用过
  //      ⇒ 说「用完了」等于告诉他「你烧掉了 100 万」⇒ 他会去续费。
  //      这是 100 万赠送这个产品承诺上最糟的一句话。
  //   ③ 什么都没有        → 他**从来没有**额度（赠送还没发 / 已被撤销）
  //      ⇒ 说「用完了」同样是假话，而且会把他引向一个解决不了问题的动作。
  //
  // ⚠️ 判据只用**服务端给的 `status`**，不在本地拿 `expiresAt` 比时间：
  //   那会重复发明过期判定，而客户端与服务端是两个独立发版的仓
  //   （Δ59/Δ77 都栽过「时区/口径各算各的」这一课）。
  //   ⭐ 所以下面那个 `expiresAt: 2099` 而 `status: 'expired'` 的组合，
  //     本组件一律以 `status` 为准。
  //
  // ⭐ `hasActive` 那一档不是多余的：服务端把剩余量扣到 0 与把 status 翻成
  //   `exhausted` 是**两次**写入 ⇒ 中间存在一个「active 且读数为 0」的窗口。
  //   那个窗口里说「暂无可用算力」是错的（他**有**这笔额度），
  //   说「用完了」才对 ⇒ 归到「算力已用完」。
  const baseLabel = !balance
    ? status === 'loading' ? '算力读取中…' : '算力'
    // Δ70：读得到字段但值不可解析 —— 与 ① 同样按「读不到」显示，
    // 绝不显示「算力已用完」。
    : available == null
      ? status === 'loading' ? '算力读取中…' : '算力'
      // ⚠️ 余额先判：连余额都没了的时候，「算力已用完」比「今日已用完」更具体 ——
      //   他连**明天**都等不到，只说「今天」反而弱化了事实。
      //   （第一版把 `dailyCapReached` 放在这一档**之前**，于是 `available === 0`
      //   时会说「今日算力已用完」—— 与下面注释写的优先级相反。
      //   是守卫 ②「余额为空时不该再提今日」当场顶出来的。）
      : available <= 0
        ? quotaShortfall(balance).label
        // ⚠️ plan 065 Δ172：**第四个真值**，日上限已用满。
        //
        //   到这里 `available > 0` 恒成立 —— 而标签原来只有这一条路：
        //   「X 算力」。日上限已用满时组件只把 `TONE_LOW` 从灰改成琥珀，
        //   **一个正数摆在不能用的地方**，用户只会以为一切正常，
        //   然后撞上 402 才知道。药丸存在的意义正是「用之前就告诉他」，
        //   而它自己那段注释写的就是「今天就可能被拒，**值得提前说**」——
        //   ⭐ 代码只做到了变色，注释描述的是它**做不到**的那件事。
        : dailyCapReached(balance)
          ? '今日算力已用完'
          // ⚠️ plan 065 Δ258：**第五个真值** —— 接近日上限但**还没用满**。
          //
          //   之前这里只把药丸从灰改成琥珀，**一个字都不说**：
          //   一个正数摆在「今天可能发不出去」的地方，用户以为一切正常，
          //   然后撞上 402 才知道。而药丸存在的意义正是「**用之前就告诉他**」。
          //
          //   为什么必须说话（Δ253 立的门槛）：**它让用户做的事不一样** ——
          //   知道了就会收手等明天重置，不知道就会一路走到 402。
          //   ⭐ 而只变色够不着：琥珀与灰色的差别对多数人是不可感知的，
          //   且颜色**不携带任何「该做什么」的信息**。
          //
          //   ⭐ 措辞选「快用完」而不是「将满」：中文里「满」可以读成
          //   「额度将被充满」（褒义），与「已用完」放在一起会读反。
          : (() => {
            const ratio = dailyCapRatio(balance);
            return ratio != null
              && ratio >= DAILY_CAP_WARN_RATIO
              // 上面的 `dailyCapReached` 已先判掉 ratio ≥ 1 ⇒ 这里恒 < 1
              ? `${formatQuota(available)} 算力 · 今日快用完`
              : `${formatQuota(available)} 算力`;
          })();

  // ⚠️ plan 065 Δ297：临期是**与上面各档正交**的另一个事实，所以**叠加**而不是替换 ——
  //   「今日快用完」和「3 天后到期」可以同时成立，两个都真。
  //   只在余额还有时叠加：那三档（用完 / 过期 / 从来没有）各有专属文案，
  //   塞一句「N 天后到期」进去会稀释 Δ167.2 刚拆开的那三个区分。
  const label = expiry.urgent && available != null && available > 0
    ? `${baseLabel} · ${expiry.days === 0 ? '今天到期' : `${expiry.days} 天后到期`}`
    : baseLabel;

  const Wrapper: any = onOpenEntitlements ? 'button' : 'div';

  return (
    <Wrapper
      {...(onOpenEntitlements
        ? { onClick: onOpenEntitlements, type: 'button', title: '查看我的算力' }
        : {})}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs ${tone} ${
        onOpenEntitlements ? 'hover:bg-claude-surfaceInset transition-colors' : ''
      }`}
    >
      <BoltIcon className="w-3.5 h-3.5" aria-hidden="true" />
      <span>{label}</span>
    </Wrapper>
  );
};

export default OfficialQuotaPill;
