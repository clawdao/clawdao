/**
 * `features/feedback/dispatchState.ts` —— 「立即执行」的**三态文案**（plan 122 / 设计底稿 §10.14.4）
 *
 * ## ⭐ 用户口径（必须满足）
 *
 * | 情形 | 文案 | 条目上的标记 |
 * |---|---|---|
 * | 本机在线 | 「已下发 · 本机 ClawDao 正在处理（≤1 秒内接走）」 | 已下发 · 正在处理 |
 * | 本机未运行 | 「已下发 · 本机 ClawDao 未运行，将在它启动后立即执行」 | 已下发 · 等本机启动 |
 * | 已终态 | 「已结束」 | 已结束 |
 *
 * ⚠️⚠️ **绝不显示「已执行」** —— 说「已执行」等于宣称「机器上真的跑完了」，
 *   而客户端**没有**这个事实（执行进度不上报服务端，本机执行态也只有 sidecar 知道）。
 *   判据守卫 `G19`（`taskCenterGuards`）：源码 / 界面都不得出现「已执行」这四个字。
 *
 * ## 判据（只用 sidecar 给的**事实**，不推断）
 *
 * - `autoManage.terminalAt` 有值 ⇒ 已终态
 * - `autoManage.dispatchedAt` 有值 ∧ `daemon.running` ⇒ 正在处理
 * - `autoManage.dispatchedAt` 有值 ∧ `!daemon.running` ⇒ 等本机启动
 * - `daemon.running === false` 且无 dispatchedAt ⇒ 「本机 ClawDao 未运行」
 * - 其余 ⇒ 「等待下发」
 *
 * ⚠️ **不推断「是否我的 issue」**（Lead 裁决 1：服务端下发即有权）。
 *
 * @module features/feedback/dispatchState
 */
import type { AutoManagePayload } from '../../services/issues/issueClient';
import type { DaemonFact } from '../task-center/orchestration';
import { formatScheduleMoment } from './format';

/** 「立即执行」的展示态。 */
export type DispatchPhase =
  | 'idle' // 还没点过 / 没有下发记录
  | 'dispatched-running' // 已下发，本机在跑
  | 'dispatched-waiting' // 已下发，本机没运行
  | 'terminal'; // 已终态

/** 展示态 ⇒ 一句话提示（人话）。 */
export const DISPATCH_PHASE_MESSAGE: Record<DispatchPhase, string> = {
  idle: '',
  'dispatched-running': '已下发 · 本机 ClawDao 正在处理（≤1 秒内接走）',
  'dispatched-waiting': '已下发 · 本机 ClawDao 未运行，将在它启动后立即执行',
  terminal: '已结束',
};

/** 展示态 ⇒ 条目上的短标记。 */
export const DISPATCH_PHASE_BADGE: Record<DispatchPhase, string> = {
  idle: '',
  'dispatched-running': '已下发 · 正在处理',
  'dispatched-waiting': '已下发 · 等本机启动',
  terminal: '已结束',
};

/** 由事实算展示态（**纯函数** —— 守卫直接测它）。 */
export function resolveDispatchPhase(input: {
  autoManage?: AutoManagePayload | null;
  daemon?: DaemonFact | null;
}): DispatchPhase {
  const terminalAt = input.autoManage?.terminalAt;
  if (terminalAt) return 'terminal';
  const dispatchedAt = input.autoManage?.dispatchedAt;
  if (!dispatchedAt) return 'idle';
  // ⭐ 只有这两种 —— 「已执行」不存在于本枚举里（结构上不可能显示）
  return input.daemon?.running ? 'dispatched-running' : 'dispatched-waiting';
}

/**
 * ⭐⭐ v1.0.38 / plan 175 —— **托管单的一句话视图**（人话）。
 *
 * ## 为什么要有它（用户批注②：「有了托管和排期，客户端却没有该任务」）
 *
 * 旧的 `resolveDispatchPhase` 只看 `terminalAt` / `dispatchedAt` / `daemon.running`
 * ⇒ **排期（`mgMode='scheduled'` + `notBefore`）完全没被渲染** ⇒
 * 用户只看到「已托管」，不知道**排到什么时候**、**本机有没有在跑**。
 *
 * ## 判据的来源（**客户端不复制服务端判据**）
 *
 * | 层 | 事实来源 | 用什么 |
 * |---|---|---|
 * | 本机执行态 | sidecar `managed_issues`（**只有本机知道**） | `local.status` / `local.percent` / `local.error` |
 * | 托管事实 | 服务端 `auto_manage`（11 键冻结契约） | `mgEnabled` / `mgMode` / `notBefore` / `dispatchedAt` / `terminalAt` |
 * | 本机是否在跑 | sidecar 编排器 | `daemon.running` |
 *
 * ⚠️ **绝不显示「已执行」**（G19 守卫）。
 * ⚠️ **不判断「到点没到点」**（S3 守卫）—— 排期时刻只是**显示**服务端给的值。
 */
export interface ManagedView {
  /** 一句话（人话）。 */
  label: string;
  /** 语义色调。 */
  tone: 'gray' | 'blue' | 'green' | 'red' | 'amber';
  /** 行内短标记。 */
  badge: string;
}

/** 本机执行态（sidecar `managed_issues.managed` 的形状子集）。 */
export interface LocalManagedState {
  status?: string;
  percent?: number;
  queueReason?: string | null;
  error?: string | null;
}

/**
 * ⭐ 托管单的一句话视图（**纯函数** —— 守卫直接测它）。
 *
 * @param now 当前时刻（用于把排期时刻写成「今天 / 明天 / 具体日期」）
 */
export function resolveManagedView(input: {
  autoManage?: AutoManagePayload | null;
  daemon?: DaemonFact | null;
  local?: LocalManagedState | null;
  now?: number;
  /** ⭐ plan 048：服务端托管终态结果（只读；只用于把「已结束」说得具体）。 */
  outcome?: { state?: string | null; error?: string | null } | null;
}): ManagedView {
  const { autoManage, daemon, local, outcome } = input;
  const localStatus = String(local?.status || '');

  // ① 本机执行态最具体（**只有本机知道**）⇒ 先用它。
  if (localStatus === 'running') {
    const percent = typeof local?.percent === 'number' ? local.percent : null;
    return {
      label: percent === null ? '本机执行中' : `本机执行中（${Math.max(0, Math.min(100, percent))}%）`,
      tone: 'blue',
      badge: '执行中',
    };
  }
  if (localStatus === 'done') {
    return { label: '本机已完成', tone: 'green', badge: '已完成' };
  }
  if (localStatus === 'failed') {
    return {
      label: `本机已阻塞${local?.error ? '：' + local.error : ''}`,
      tone: 'red',
      badge: '已阻塞',
    };
  }
  if (localStatus === 'queued') {
    return {
      label: local?.queueReason ? `排队中（${local.queueReason}）` : '排队中，等待执行',
      tone: 'blue',
      badge: '排队中',
    };
  }
  if (localStatus === 'cancelled') {
    return { label: '本机已取消', tone: 'gray', badge: '已取消' };
  }
  if (localStatus === 'verifying') {
    return { label: '本机已跑完，等待验收', tone: 'blue', badge: '待验收' };
  }

  // ② 服务端托管事实。
  const enabled = autoManage?.mgEnabled === true;
  if (autoManage?.terminalAt) {
    const state = String(outcome?.state || '');
    if (state === 'failed') {
      return {
        label: `已结束 · 执行失败${outcome?.error ? `：${String(outcome.error).slice(0, 120)}` : ''}`,
        tone: 'red',
        badge: '已结束 · 失败',
      };
    }
    if (state === 'cancelled') {
      return { label: '已结束 · 已取消', tone: 'gray', badge: '已结束 · 取消' };
    }
    if (state === 'done') {
      return { label: '已结束 · 执行完成（待平台验收）', tone: 'green', badge: '已结束 · 完成' };
    }
    return { label: '已结束（服务端已结算）', tone: 'gray', badge: '已结束' };
  }
  if (!enabled) {
    return { label: '未托管', tone: 'gray', badge: '未托管' };
  }
  if (autoManage?.mgMode === 'scheduled' && autoManage.notBefore) {
    const moment = formatScheduleMoment(autoManage.notBefore, input.now ?? Date.now());
    return { label: `已排期：${moment} 执行`, tone: 'amber', badge: `已排期 ${moment}` };
  }
  if (autoManage?.mgMode === 'urgent') {
    return { label: '已下发 · 立即执行', tone: 'blue', badge: '已下发 · 立即执行' };
  }
  if (autoManage?.dispatchedAt) {
    return daemon?.running
      ? { label: '执行中', tone: 'blue', badge: '执行中' }
      : { label: '已下发 · 等本机启动', tone: 'amber', badge: '已下发 · 等本机启动' };
  }
  return { label: '已下发 · 等本机启动', tone: 'amber', badge: '已下发 · 等本机启动' };
}

/**
 * ⭐⭐ plan 183（用户批注①②：终态行「已结束」出现 2 次 + 失败原因被前缀淹没）——
 * **终态行的原因行**：只说结果细节，**不带「已结束」前缀**。
 *
 * ## 为什么单独要有它
 *
 * 终态行上「已结束」这个词条会出现在多处（`已结束 · 只读` 文本、托管一句话 badge），
 * 原因行再以 `已结束 · 执行失败：…` 开头就是第 3 次重复 ⇒ 视觉噪音。
 * ⇒ badge 已经说了「已结束 · 失败 / 完成」，原因行只补**细节**：
 * 失败原因（人话）、待验收、可重新托管开新一轮。
 *
 * ⚠️ 绝不出现「已执行」（G19 守卫）。
 */
export function describeTerminalOutcomeDetail(
  outcome?: { state?: string | null; error?: string | null } | null,
): string {
  const state = String(outcome?.state || '');
  if (state === 'failed') {
    return outcome?.error
      ? `失败原因：${String(outcome.error).slice(0, 160)}`
      : '执行失败（服务端未返回原因）';
  }
  if (state === 'cancelled') return '已取消 —— 重新打开托管即开新一轮';
  if (state === 'done') return '执行完成，待平台验收';
  return '服务端已结算';
}

/** 本机 daemon 的状态条文案（反馈工作台与承接任务两处**共用一份**）。 */
export function describeDaemon(daemon?: DaemonFact | null): {
  online: boolean;
  text: string;
} {
  if (!daemon) {
    return { online: false, text: '本机 ClawDao 执行器状态未知' };
  }
  if (!daemon.running) {
    return { online: false, text: '本机 ClawDao 未运行 —— 托管单会在它启动后立即执行' };
  }
  // ⭐ 2026-12-09：注册终态（instanceId 已绑别的账号）⇒ 别再说「正在领取托管单」（自欺）。
  if (daemon.registrationState === 'blocked') {
    return { online: false, text: '本机已绑定到另一个账号 —— 托管单收不到，请点「重新连接」改绑' };
  }
  if (!daemon.lastPollAt) {
    return { online: true, text: '本机 ClawDao 运行中（尚未完成首次领取）' };
  }
  return { online: true, text: '本机 ClawDao 运行中，正在领取托管单' };
}

/**
 * ⭐⭐ 2026-12-09 —— **本机实例注册问题的人话 + 能不能自愈**（纯函数，守卫直接测它）。
 *
 * ## 为什么要有它（用户报：旧令牌残留 ⇒ 409 每 30 秒一条，界面无提示）
 *
 * 旧实现只把 `lastRegistrationError` 当一行黄色警告禅着 ⇒ 用户既不知道
 * 【为什么收不到托管单】，也不知道【该干什么】，而 sidecar 还在无限重试。
 *
 * ⇒ 现在把两件事**分开**说：
 * - `retrying`（网络 / 5xx，可自愈）⇒ 告诉用户在自动重试，**不用他动手**；
 * - `blocked`（**终态**：同一 DAO 内已绑到另一个账号）⇒ 告诉用户**重试不会好**，
 *   并给出口（调用方渲染「重新连接」按钮 ⇒ force 重新配对 + 重建本机执行器）。
 *
 * @returns `null` = 没有注册问题（不渲染提示）
 */
export function describeInstanceRegistration(daemon?: DaemonFact | null): InstanceRegistrationView | null {
  if (!daemon) return null;
  const raw = (daemon.registrationBlockedReason || daemon.lastRegistrationError || '').trim();
  if (daemon.registrationState === 'blocked') {
    return {
      terminal: true,
      label:
        '这台机器已绑定到另一个账号（同一 DAO 内），需要重新连接以改绑到当前账号 —— '
        + '重新连接会用当前账号重新注册这台机器（仅换设备令牌无效）；旧账号上的托管不会迁移。',
      detail: raw || null,
    };
  }
  if (!raw) return null;
  return {
    terminal: false,
    label: '本机实例还没在服务端注册成功 —— 服务端定向推过来的托管单本机接不到；已改为指数退避自动重试（网络 / 服务端恢复后自愈）。',
    detail: raw,
  };
}

/** `describeInstanceRegistration` 的返回值（终态 vs 可自愈）。 */
export interface InstanceRegistrationView {
  /** ⛔ 终态：自动重试**不会**成功 ⇒ 调用方必须给用户一个出口（重新连接）。 */
  terminal: boolean;
  /** 一句话（人话）。 */
  label: string;
  /** 服务端原文（详情行；`null` = 服务端没给原因）。 */
  detail: string | null;
}

/**
 * ⭐ v1.0.35 / plan 123 —— **本机执行态**的一句话（与「服务端状态」严格分开）。
 *
 * ## 为什么必须有它
 *
 * 用户 2026-11-16 批注：「当前会话任务」卡上显示「修复中」，**实际没有任何执行**
 * ⇒ 病根是那张卡把 **issue 的服务端 12 态**当成了「本机在跑」的证据。
 * ⇒ 现在卡上**两行**：① 服务端状态（平台侧）② 本机执行态（这台机器）。
 *
 * ⚠️ 真源是本机 sidecar 的 `managed_issues`（第 ③ 层，不上报服务端）⇒
 *   **拿不到就如实说「未交给 ClawDao 执行」**，绝不拿服务端状态顶替。
 */
export interface LocalExecutionView {
  /** 一句话（人话）。 */
  label: string;
  /** 语义色调（`gray` = 没在跑 / `blue` = 在跑 / `green` = 完成 / `red` = 失败）。 */
  tone: 'gray' | 'blue' | 'green' | 'red';
}

/** 把本机执行态（sidecar 的 `managed_issues.managed`）渲染成一句话。 */
export function describeLocalExecution(managed?: {
  status?: string;
  percent?: number;
  queueReason?: string | null;
  error?: string | null;
} | null): LocalExecutionView {
  if (!managed || !managed.status) {
    return { label: '未交给 ClawDao 执行（本机没在跑）', tone: 'gray' };
  }
  switch (managed.status) {
    case 'managed':
      return { label: '已交给 ClawDao，等待下发', tone: 'blue' };
    case 'queued':
      return {
        label: managed.queueReason ? `排队中（${managed.queueReason}）` : '排队中，等待执行',
        tone: 'blue',
      };
    case 'running':
      return {
        label:
          typeof managed.percent === 'number'
            ? `本机执行中（${Math.max(0, Math.min(100, managed.percent))}%）`
            : '本机执行中',
        tone: 'blue',
      };
    case 'verifying':
      return { label: '本机已跑完，等待验收', tone: 'blue' };
    case 'done':
      return { label: '本机已完成', tone: 'green' };
    case 'failed':
      return { label: `本机执行失败${managed.error ? '：' + managed.error : ''}`, tone: 'red' };
    case 'cancelled':
      return { label: '本机已取消', tone: 'gray' };
    default:
      return { label: `本机状态：${managed.status}`, tone: 'gray' };
  }
}
