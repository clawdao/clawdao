/**
 * First-run LLM setup guidance modal.
 *
 * Shown whenever a chat surface detects "no model / no API key" instead
 * of leaving the raw `Gateway error: 500 — No API key found...` bubble.
 * The two supported paths are deliberately equal-weight:
 *
 *   1. Login / register to receive the 1,000,000-token newcomer grant.
 *   2. Bring your own API key, using the exact same
 *      <ApiProviderConfigForm /> as Settings → 模型管理.
 *
 * No API-key value is read, logged, or stored by this component.
 */

import React, { useEffect, useState } from 'react';
import { Modal } from 'antd';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BookOpenIcon,
  GiftIcon,
  KeyIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline';
import { ApiProviderConfigForm } from '../model-management/ApiProviderConfigForm';
import type { LlmSetupReason } from '../../services/llm/llmSetupPrompt';
import { formatQuota } from '../../utils/quotaFormat';
// ⭐ v1.0.40 / plan 196 P1-5 —— 「去续费」直达购买页（与用户中心「续期」同一 URL 实现）。
import { openExternal } from '../../services/imChannel/port';
import { getDdnHubPurchaseUrl } from '../../services/ddnHubConfig';

/**
 * Per-reason copy for the official-gateway failure modes.
 *
 * Kept as data (not a chain of ternaries in JSX) so the wording can be
 * reviewed as a set — the whole point is that these five cases read as
 * five genuinely different situations, not one template with the nouns
 * swapped.
 */
interface GatewayNotice {
  eyebrow: string;
  title: string;
  body: string;
  /** Tailwind gradient classes for the icon tile. */
  tone: string;
  /** Primary action label; the action itself stays the same two paths. */
  primaryLabel: string;
  /**
   * Whether offering "configure your own key" is a sensible next step.
   * False when the user's own config is fine and the problem is elsewhere.
   */
  offerOwnKey: boolean;
}

/**
 * 官方算力失败原因 → 弹窗卡片。
 *
 * ⚠️ 类型是 `Partial<Record<LlmSetupReason, …>>` 而不是 `Record<string, …>`（Δ51）。
 *   原来是 `Record<string, GatewayNotice>`，于是**编译器不认 reason 这个词**：
 *   新增一个 `LlmSetupReason` 却不加卡片，TS 一声不吭，
 *   运行时掉进 else 分支显示「还差一步，配置大模型」——
 *   正是 `unknown` 曾经干的事（Δ47 / Δ50 / Δ51 是同一个毛病的第三次出现）。
 *
 * `Partial` 是刻意的：`no-model` 与 `no-api-key` **故意**不建卡片，
 * 它们共享下面那个「还差一步」分支的两张大卡 ——
 * **「登录 / 领 100 万」与「用自己的 Key」对这两种用户都是成立的出路**：
 * 官方算力开着但 DDN 登录态过期的用户该点前者，
 * 自有 Key 失效的用户该点后者。卡片本身对两者都对。
 *
 * ⚠️ Δ178：共享**卡片**没问题，有问题的是共享**标题**——
 *   原来整个通用分支只有一套标题「还差一步 / **配置大模型**后，
 *   员工就能开始工作」，而 `no-api-key` 并不等于「你什么都没配」：
 *   实测（探针渲染 + 真实 wire 形状，3/3 命中）三种「**配好了**、只是凭证失效」
 *   的场景都会走到这里 —— 自有 Key 写错 / 自有 Key 被删 / DDN 登录态过期。
 *   于是同一个回合里气泡说「访问凭证无效或未配置」（Δ68 修对的）、
 *   弹窗说「你还没配置大模型」，**两句话互相打脸**。
 *   ⇒ 修法是给通用分支的**标题**按 reason 分流，卡片保持共享。
 *
 *   ⚠️ 第一版试过给 `no-api-key` 建 `GATEWAY_NOTICES` 卡片（把它挪出通用分支），
 *   **被守卫当场顶回来**：网关分支只有「改用自己的 API Key」一个动作，
 *   对一个正在用自有 Key、只是想修正它的用户，这句话**也是错的** ——
 *   把问题挪走不等于解决。（与 Δ176「同一处修复的交互要单独钉」同族。）
 *
 *   至于「哪些该有、哪些故意没有」，由
 * `__tests__/LLMRequiredModal.test.tsx` 的域一致性用例钉住，
 * 类型管拼写、测试管缺口，各管一半。
 */
const GATEWAY_NOTICES: Partial<Record<LlmSetupReason, GatewayNotice>> = {
  'balance-exhausted': {
    eyebrow: '算力已用完',
    title: '官方算力额度用完了',
    body: '你的模型设置没有问题，只是赠送和购买的算力已经用完。'
      + '可以登录查看或续期，也可以改用自己的 API Key 继续用。',
    tone: 'from-rose-500 to-orange-500 shadow-rose-500/20',
    primaryLabel: '查看 / 续期算力',
    offerOwnKey: true,
  },
  'daily-cap': {
    eyebrow: '今日额度已用完',
    title: '今天的算力用完了，明天自动恢复',
    body: '为了避免单个账号一天消耗过多，官方算力有每日上限。'
      + '你的算力没有丢失，明天会自动恢复；现在也可以先用自己的 API Key。',
    tone: 'from-amber-500 to-orange-500 shadow-amber-500/20',
    primaryLabel: '知道了',
    offerOwnKey: true,
  },
  'model-not-allowed': {
    eyebrow: '模型未开放',
    title: '这个模型官方还没开放',
    body: '你选的模型不在官方算力当前支持的范围内。'
      + '可以在设置里换一个已开放的模型，或者改用自己的 API Key。',
    tone: 'from-sky-500 to-indigo-500 shadow-sky-500/20',
    primaryLabel: '查看官方可用模型',
    offerOwnKey: true,
  },
  'gateway-unavailable': {
    eyebrow: '官方算力暂时不可用',
    title: '官方算力暂时不可用',
    body: '这是平台侧的临时问题，你的设置完全正常，不需要做任何改动。'
      + '稍后重试即可；着急的话可以先用自己的 API Key。',
    tone: 'from-slate-500 to-slate-600 shadow-slate-500/20',
    primaryLabel: '知道了',
    offerOwnKey: true,
  },
  'account-disabled': {
    // 刻意**不**复用 `no-api-key`（那是「去配置 API Key」）
    // 也不复用 `gateway-unavailable`（那是「平台侧问题，稍后重试」）：
    // 账号被停用是**平台主动做的动作**，用户重新配 Key、稍后重试都没用。
    // 唯一出路是联系客服 —— 文案必须说到这一点，否则用户会反复重试。
    // offerOwnKey 仍然给：万一他确实有自有 Key，那是他唯一能立刻继续走的路。
    eyebrow: '账号已被停用',
    title: '这个账号已被停用',
    body: '平台已停用该账号，官方算力无法使用。'
      + '这不是你的设置问题，重新配置或稍后重试都不会恢复，请联系客服了解详情。',
    tone: 'from-rose-500 to-red-600 shadow-rose-500/20',
    primaryLabel: '联系客服',
    offerOwnKey: true,
  },
  'dao-access-denied': {
    // 刻意**不**复用 `no-api-key`（他配好了）、也不复用 `gateway-unavailable`
    // （责任不在平台侧，官方算力本身是好的）。
    // 算力账本按 DAO 分账（D10），他被挡在门外的原因只有一个：
    // **他不是那个组织的成员**。唯一出路是找该组织的 owner 把他加进去，
    // 文案必须说到这一点 —— 否则他会以为是设置问题，反复重配 API Key。
    eyebrow: '不在该组织内',
    title: '你不是这个组织的成员',
    body: '官方算力按组织记账，你的账号还没被加入这个组织，所以暂时用不了。'
      + '这不是设置问题：请让该组织的负责人把你加为成员，或改用你自己的 API Key。',
    tone: 'from-amber-500 to-rose-500 shadow-amber-500/20',
    // 客户端没有「邀请成员」的入口，CTA 不能编一个不存在的动作。
    primaryLabel: '知道了',
    offerOwnKey: true,
  },
  'gateway-not-in-rollout': {
    // 刻意**不**复用 `gateway-unavailable`（「平台侧临时问题，稍后重试」）：
    //   那句话里的「稍后重试即可」在这个场景是**假的** —— 灰度名单不会
    //   因为用户重试而变，叫他重试只会让他反复点。
    // 也不复用 `dao-access-denied`（「让 owner 把你加进去」）：
    //   他**已经是**成员了，那个动作对他无效。
    // 唯一诚实的出路只有两条：等平台开放，或改用自有 Key。
    eyebrow: '组织尚未开放',
    title: '你的组织还没开放官方算力',
    body: '官方算力正在按组织分批开放，你的组织暂时不在这一批里。'
      + '这不是设置问题，不需要改动任何配置，开放后会自动生效；'
      + '着急的话可以先用自己的 API Key。',
    tone: 'from-sky-500 to-indigo-500 shadow-sky-500/20',
    // 客户端没有「申请开放」的入口，CTA 不能编一个不存在的动作。
    primaryLabel: '知道了',
    offerOwnKey: true,
  },
  'unknown': {
    // ⚠️ 刻意**不**说「还差一步 / 配置大模型」（Δ51）。
    //   原来 `unknown` 根本没有卡片，直接掉进那个 else 分支，
    //   于是「调用失败但原因没识别出来」被展示成「你什么都没配」。
    //   而走到这里的用户是**已经配好了**的 —— 这是 Δ47 同一类谎报，
    //   在弹窗这一侧重演了一遍。
    //
    //   也不说「稍后重试就好」：`gateway-unavailable` 已经占了那个位置，
    //   两者混在一起会让真正可重试的场景失去意义。
    //   这里只做两件事：说清**不是你的设置问题**，给一条**能立刻走的路**。
    eyebrow: '调用失败',
    title: '官方算力调用失败',
    body: '这次请求没能完成，原因暂未识别。你的模型和设置都不需要改动 —— '
      + '可以直接重试；如果反复出现，请把下面这段错误带给客服。',
    tone: 'from-amber-500 to-orange-600 shadow-amber-500/20',
    primaryLabel: '知道了',
    offerOwnKey: true,
  },
  'rate-limited': {
    // 刻意**不**说「额度用完」或「平台故障」：
    // 这两件事一个都没发生，用户的算力分毫未少、平台也一切正常。
    // 他唯一能做的是等 —— 所以文案只讲「等多久、别改设置」。
    eyebrow: '请求太频繁',
    title: '发得太快啦，歇一下就好',
    body: '官方算力对发送频率有保护，避免单个账号刷得太猛。'
      + '你的设置和算力都没有问题，等几秒再发就行。',
    tone: 'from-teal-500 to-emerald-500 shadow-teal-500/20',
    // 「等」是唯一出路 —— 给一个「配置 Key」按钮会把人引向错误的修复动作。
    // 真想立刻继续，自有 Key 是另一条路（下面单独给），但它不是「修这个问题」。
    primaryLabel: '知道了',
    offerOwnKey: true,
  },
};


/**
 * 通用分支的**标题与正文**：随 reason 分流（Δ178）。
 *
 * 下面那两张大卡（登录领 100 万 / 用自己的 API Key）对 `no-model` 与
 * `no-api-key` **都是成立的出路**，所以卡片共享；**不成立的是标题** ——
 * 「配置大模型后，员工就能开始工作」对「配好了、只是凭证失效」的用户是谎话。
 *
 * ⚠️ 措辞刻意避开「未配置 / 还没配 / 没有配置」：这三个字对**已配置**的用户
 *   就是谎报（域一致性用例 ① 正是为此存在）。「不可用」对两种情况都为真。
 */
const GENERIC_HEADLINE: Partial<Record<LlmSetupReason, { title: string; body: string }>> = {
  'no-model': {
    title: '配置大模型后，员工就能开始工作',
    body: '数字员工需要一个可用的大模型才能回复消息。选择下面任意一种方式完成配置。',
  },
  'no-api-key': {
    // 「还差一步」这个 eyebrow 对两种情况都为真（确实还差一步），
    //   假的是标题里「配置**大模型**」那半句。
    title: '访问凭证不可用',
    body: '数字员工需要一个可用的访问凭证才能回复消息。'
      + '如果是第一次使用，在下面挑一种方式；'
      + '如果之前能正常对话，那多半是凭证过期了，或者改动后没有保存成功 —— 点「立即配置」检查一下。',
  },
};

interface LLMRequiredModalProps {
  open: boolean;
  onClose: () => void;
  /** Open the existing AccountSessionModal (login / register entry). */
  onLogin: () => void;
  /**
   * 官方算力**剩余额度**（`officialGateway.balance.available`）。
   * `null` / `undefined` = **读不到**，不等于 0（Δ70）。
   *
   * ⚠️ 有了它，用户点「续费」之前**不需要**先跳去用户中心看余额 ——
   *   这些事实客户端全都读得到，让用户自己去查是把负担推给用户。
   */
  gatewayAvailable?: number | null;
  /**
   * 余额读取**失败的具体原因**（2026-11）。
   *
   * ⚠️ 服务端成功时永远返回明确数字（含 0），所以「读不到」必然是
   * 网络 / HTTP / 解析三者之一 —— 有具体原因就不该显示「正在读取…」。
   */
  gatewayBalanceError?: string | null;
  /** 官方算力总开关当前是否已开启（`activeModelIds.llm === 网关条目`）。 */
  gatewayEnabled?: boolean;
  /**
   * **就地**开启官方算力（2026-10-11）。
   *
   * 余额充足却没开开关时，最该做的是**直接给一个开关**，
   * 而不是让用户去设置页自己找那个开关再回来。
   */
  onEnableGateway?: () => void | Promise<void>;
  /** 是否正在执行开启动作（按钮 loading / 禁用）。 */
  enablingGateway?: boolean;
  /**
   * 打开**用户中心**（`MemberBenefitsModal`：剩余算力 / 额度明细 / 用量明细 / 会员版）。
   *
   * ⚠️ 2026-10-11：这一条是**独立回调**，不复用 `onLogin`。
   *   `onLogin` 的语义是「打开账号桥接弹窗（登录 / 注册入口）」，
   *   而「用户中心」是另一个组件 —— 上一版把两者混用，
   *   结果已登录用户点「打开账号中心」看到的是**账号桥接弹窗**而不是用户中心。
   *   两个按钮在两种登录态下指向**两个不同的组件**，共用一个回调必然有一半是错的。
   */
  onOpenUserCenter?: () => void;
  /**
   * 是否已登录（2026-10-11）。
   *
   * ⚠️ 没有它，弹窗会对**已登录**用户说「登录 / 注册，领取 100 万 Token」——
   *   用户实测截图确认过这个现象。已登录时那张推荐卡必须换成
   *   「打开账号中心」而不是「去登录」。
   */
  loggedIn?: boolean;
  /** Open the provider setup documentation. */
  onOpenDocs: () => void;
  /** Called after ApiProviderConfigForm saved successfully. */
  onConfigured: () => void;
  /** Optional: replay the step-by-step sidebar tour. */
  onOpenGuide?: () => void;
  /**
   * Why the modal opened. Omitted / `no-model` keeps the original
   * "you haven't configured a model" framing.
   *
   * The gateway reasons matter because the user's configuration is FINE —
   * they ran out of quota, hit today's cap, picked a model the platform
   * hasn't opened, or the platform itself is down. Telling someone whose
   * model is configured to "配置大模型" reads as "the app thinks I'm an
   * idiot", so each reason gets its own copy and its own actions.
   *
   * ⚠️ Δ178：`no-api-key` 原来也在「没配」那一支，现在有专属卡片 ——
   *   它同样可能是「配好了、凭证失效」（见 `GATEWAY_NOTICES['no-api-key']`）。
   */
  reason?: LlmSetupReason;
}

const LLMRequiredModal: React.FC<LLMRequiredModalProps> = ({
  open,
  onClose,
  onLogin,
  onOpenUserCenter,
  gatewayAvailable = null,
  gatewayBalanceError = null,
  gatewayEnabled = false,
  onEnableGateway,
  enablingGateway = false,
  loggedIn = false,
  onOpenDocs,
  onConfigured,
  onOpenGuide,
  reason,
}) => {
  const [mode, setMode] = useState<'choice' | 'configure'>('choice');

  useEffect(() => {
    if (!open) setMode('choice');
  }, [open]);

  /**
   * 已登录时这张主卡**就地可操作**的四种形态（2026-10-11）。
   *
   * ── 为什么不让用户「自己去看」─────────────────────────────────────────
   *   余额与开关状态**客户端全都读得到**（`officialGateway.balance` /
   *   `model.activeModelIds`）。让用户先跳去用户中心确认余额、再去设置页找开关、
   *   再回来继续对话 —— 这是把本来可以一步完成的事拆成三步，
   *   而且中途任何一步失败他都只能看到「没有可用模型」。
   *
   * ── 四态（顺序承重）──────────────────────────────────────────────────
   *   ① 余额**读不到** ⇒ 只说「正在读取」，**不许**说「用完了」也不许说「去开通」
   *      （读不到 ≠ 没有，Δ70）。
   *   ② 余额 **0** ⇒ 说「用完了」，动作是**续费**（不是开通 —— 他已经开着了）。
   *   ③ 余额 **>0 且开关未开** ⇒ 直接给「一键开启官方算力」，
   *      **不再让用户跳转**去找那个开关。
   *   ④ 开关**已开** ⇒ 「打开用户中心」（他此刻缺的是模型条目，不是开关）。
   */
  const officialCard = (() => {
    const openUserCenter = () => onOpenUserCenter?.();
    if (gatewayAvailable == null) {
      // ⚠️ 有具体原因就说原因 —— 「正在读取…」对一个已经失败的请求是**谎报**
      //   （它在说「我还在读」，而实际上这次读已经结束了）。
      //   没给原因（还在读）才显示「正在读取」。
      if (gatewayBalanceError) {
        return {
          title: '读不到算力余额',
          body: `${gatewayBalanceError}。这通常是网络或平台侧的临时故障，稍后重试即可；你的账号与额度本身没有问题。`,
          action: openUserCenter,
          actionLabel: '重试并查看用户中心',
          footnote: '也可以直接去用户中心手动刷新',
          disabled: false,
        };
      }
      return {
        title: '正在读取算力余额…',
        body: '拿到余额后我会直接告诉你下一步该做什么，不用你先去别处确认。',
        action: () => {},
        actionLabel: '读取中',
        footnote: '正在与平台同步',
        disabled: true,
      };
    }
    if (gatewayAvailable <= 0) {
      return {
        title: '算力已用完',
        body: '你的赠送额度已经用完。续费后员工即可继续使用官方算力，无需再配置模型。',
        // ⭐ v1.0.40 / plan 196 P1-5 —— 直接把人送到**购买页**。
        //   原来是 `openUserCenter`（「续费入口在用户中心」），用户还要再点一次
        //   「续期」，而那个按钮此前跳的是**官网首页**（没有任何可买的东西）。
        //   购买页 URL 与用户中心「续期」**同一个**实现（`getDdnHubPurchaseUrl`）。
        action: () => { void openExternal(getDdnHubPurchaseUrl()); },
        actionLabel: '去续费',
        footnote: '打开购买页（充值算力）',
        disabled: false,
      };
    }
    if (!gatewayEnabled) {
      return {
        title: `一键开启官方算力（剩余 ${formatQuota(gatewayAvailable)}）`,
        body: '余额充足，只是开关没打开。开启后聊天与所有 AI 员工都会改用官方算力，不需要再配置自己的 API Key。',
        action: () => { void onEnableGateway?.(); },
        actionLabel: enablingGateway ? '开启中…' : '一键开启',
        footnote: '开启后立即生效，可随时关闭',
        disabled: !onEnableGateway || enablingGateway,
      };
    }
    return {
      title: '打开用户中心，查看算力余额',
      body: '官方算力已开启，余额充足。当前缺的是可用模型条目 —— 打开用户中心确认余额后，去模型管理添加或启用一个模型。',
      action: openUserCenter,
      actionLabel: '打开用户中心',
      footnote: '赠送额度已发放，可在用户中心查看余额',
      disabled: !onOpenUserCenter,
    };
  })();

  const gateway = GATEWAY_NOTICES[reason ?? 'no-model'];
  // Δ178：只有落到通用分支时才会用到；取不到就退回 `no-model` 的那套说法。
  const generic = GENERIC_HEADLINE[reason ?? 'no-model'] ?? GENERIC_HEADLINE['no-model']!;

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      centered
      width={mode === 'configure' ? 1040 : 800}
      styles={{
        body: {
          maxHeight: '80vh',
          overflowY: 'auto',
          padding: mode === 'configure' ? 20 : 28,
        },
      }}
    >
      {mode === 'choice' ? (
        <div>
          {gateway ? (
            /* ── 官方算力失败分支 ──────────────────────────────────────
               刻意不显示「还差一步 / 配置大模型后员工就能开始工作」——
               用户的模型早就配好了，说「还差一步」等于告诉他
               「系统觉得你什么都没配」。 */
            <>
            <div className="flex items-start gap-4">
              <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br ${gateway.tone} text-white shadow-lg`}>
                <SparklesIcon className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-claude-textSecondary">
                  {gateway.eyebrow}
                </p>
                <h2 className="mt-1 text-xl font-semibold text-claude-text dark:text-claude-darkText">
                  {gateway.title}
                </h2>
                <p className="mt-2 text-sm leading-6 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                  {gateway.body}
                </p>
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-3">
              {reason === 'balance-exhausted' || reason === 'model-not-allowed' ? (
                <button
                  type="button"
                  onClick={onLogin}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-amber-600"
                >
                  <GiftIcon className="h-4 w-4" />
                  {gateway.primaryLabel}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-claude-accent px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-claude-accentHover"
                >
                  {gateway.primaryLabel}
                </button>
              )}

              {gateway.offerOwnKey && (
                <button
                  type="button"
                  onClick={() => setMode('configure')}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-claude-border px-4 py-2.5 text-sm font-semibold text-claude-text transition-colors hover:bg-claude-surfaceInset"
                >
                  <KeyIcon className="h-4 w-4" />
                  改用自己的 API Key
                </button>
              )}

              <button
                type="button"
                onClick={onOpenDocs}
                className="inline-flex items-center gap-1.5 text-sm font-medium text-claude-textSecondary transition-colors hover:text-claude-text"
              >
                <BookOpenIcon className="h-4 w-4" />
                了解更多
              </button>
            </div>
            </>
          ) : (
            <>
          <div className="flex items-start gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500 to-indigo-500 text-white shadow-lg shadow-sky-500/20">
              <SparklesIcon className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-sky-600 dark:text-sky-400">
                还差一步
              </p>
              <h2 className="mt-1 text-xl font-semibold text-claude-text dark:text-claude-darkText">
                {generic.title}
              </h2>
              <p className="mt-2 text-sm leading-6 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {generic.body}
              </p>
            </div>
          </div>

          <div className="mt-6 grid gap-4 md:grid-cols-2">
            {/* Recommended: platform account + newcomer token grant */}
            <div className="relative flex min-h-[230px] flex-col rounded-2xl border border-amber-300/70 bg-gradient-to-br from-amber-50 to-orange-50 p-5 dark:border-amber-400/30 dark:from-amber-500/10 dark:to-orange-500/5">
              <span className="absolute right-4 top-4 rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-semibold text-white">
                推荐
              </span>
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
                <GiftIcon className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-base font-semibold text-claude-text dark:text-claude-darkText">
                {loggedIn ? officialCard.title : '登录 / 注册，领取 100 万 Token'}
              </h3>
              <p className="mt-2 flex-1 text-sm leading-6 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                {loggedIn ? officialCard.body : '无需自己准备 API Key。登录后即可使用平台赠送额度，先体验再决定。'}
              </p>
              <button
                type="button"
                onClick={loggedIn ? officialCard.action : onLogin}
                disabled={loggedIn ? officialCard.disabled : false}
                className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {loggedIn ? officialCard.actionLabel : '登录 / 注册'}
                <ArrowRightIcon className="h-4 w-4" />
              </button>
              <p className="mt-2 text-center text-[11px] text-amber-700/80 dark:text-amber-300/80">
                {loggedIn ? officialCard.footnote : '首次注册赠送 100 万 Token'}
              </p>
            </div>

            {/* Bring your own key */}
            <div className="flex min-h-[230px] flex-col rounded-2xl border border-claude-border bg-claude-surfaceInset/50 p-5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400">
                <KeyIcon className="h-5 w-5" />
              </div>
              <h3 className="mt-4 text-base font-semibold text-claude-text dark:text-claude-darkText">
                使用自己的 API Key
              </h3>
              <p className="mt-2 flex-1 text-sm leading-6 text-claude-textSecondary dark:text-claude-darkTextSecondary">
                支持 OpenAI、Anthropic、DeepSeek、通义千问等主流模型服务商，数据留在本地。
              </p>
              <button
                type="button"
                onClick={() => setMode('configure')}
                className="mt-4 inline-flex items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-sky-700"
              >
                立即配置
                <ArrowRightIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={onOpenDocs}
                className="mt-2 text-center text-[11px] font-medium text-sky-600 hover:underline dark:text-sky-400"
              >
                如何申请 API Key？
              </button>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-claude-border pt-4">
            <button
              type="button"
              onClick={onOpenDocs}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-claude-textSecondary transition-colors hover:text-claude-text dark:text-claude-darkTextSecondary dark:hover:text-claude-darkText"
            >
              <BookOpenIcon className="h-4 w-4" />
              查看配置文档
            </button>
            {onOpenGuide && (
              <button
                type="button"
                onClick={onOpenGuide}
                className="text-sm font-medium text-sky-600 transition-colors hover:text-sky-700 dark:text-sky-400"
              >
                查看分步引导
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="ml-auto text-sm text-claude-textTertiary transition-colors hover:text-claude-textSecondary"
            >
              稍后再说
            </button>
          </div>
            </>
          )}
        </div>
      ) : (
        <div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMode('choice')}
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-claude-border text-claude-textSecondary transition-colors hover:bg-claude-surfaceInset hover:text-claude-text"
              aria-label="返回"
            >
              <ArrowLeftIcon className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold text-claude-text dark:text-claude-darkText">
                配置自己的 API Key
              </h2>
              <p className="mt-0.5 text-xs text-claude-textSecondary dark:text-claude-darkTextSecondary">
                选择模型服务商，填写 API Key 并保存。保存后即可关闭本窗口开始对话。
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenDocs}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-claude-border px-3 py-1.5 text-xs font-medium text-claude-textSecondary transition-colors hover:bg-claude-surfaceInset hover:text-claude-text"
            >
              <BookOpenIcon className="h-3.5 w-3.5" />
              查看文档
            </button>
          </div>

          <div className="mt-5">
            <ApiProviderConfigForm
              defaultSelectedProviderId="openai"
              onSaved={onConfigured}
            />
          </div>
        </div>
      )}
    </Modal>
  );
};

export default LLMRequiredModal;
