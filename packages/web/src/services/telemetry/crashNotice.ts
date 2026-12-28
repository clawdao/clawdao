/**
 * services/telemetry/crashNotice.ts —— v1.0.34 / plan 083 / W3
 *
 * 「崩溃通知条」的**事件出口**（与 `services/toast.ts` 同款做法）。
 *
 * ── 为什么用事件而不是 store slice ──────────────────────────────────────
 *   采集发生在**任意地方**（错误边界 / 全局监听 / SSE 桥），
 *   而渲染只发生在**一个**宿主组件里 ⇒ 用事件把两边解耦，
 *   采集侧不必认识 React、渲染侧不必认识采集。
 *   （这也是本仓 `app:showToast` 的既有范式。）
 *
 * ⚠️ **不许用 `InputAnchorPopover`**（plan 083 §2 W3 + 084 §3 #11）：
 *   那是「决策点」底座（被审批 / 问答 / 计划条 / 目标条共用）
 *   ⇒ 通知条抢那个层级 = 把「不阻塞的提示」变成「挡路的弹窗」。
 *   本通知条取段位表的 `notice`（**低于**所有决策点，见 `CRASH_NOTICE_ZINDEX`）。
 *
 * @module services/telemetry/crashNotice
 */
import type { CrashBundle } from './crashBundle';
import { DIALOG_LAYERS } from '../../components/common/dialog-layers';

/** 通知条事件名。 */
export const CRASH_NOTICE_EVENT = 'app:showCrashNotice';

/**
 * ⭐ 通知条的 z-index 段位：**从段位表取**（v1.0.34 / plan 085 W1）。
 *
 * - 决策点（审批 9000 / 问答 9100）：本通知条 **8500** ⇒ 永远在决策点**下面**
 *   ⇒ 审批弹窗不会被通知条盖住。
 *
 * ⚠️ plan 085 W1 的表里写的是 9500，但 9500 > 9100 在高 z-index 是**更高**
 *   ⇒ 与它自己的意图（「通知条低于决策点」，083 §2 W3）相反 ⇒ 取 8500。
 */
export const CRASH_NOTICE_ZINDEX = DIALOG_LAYERS.notice;

/** 事件 detail 的形状。 */
export interface CrashNoticeDetail {
  bundle: CrashBundle;
}

/**
 * ⭐ 弹一条崩溃通知（**不打扰**：不阻塞、不弹窗、不抢层级）。
 *
 * ⚠️ 这是**唯一**的通知条出口 ⇒ 「谁弹的」只有一处。
 */
export function showCrashNotice(bundle: CrashBundle): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<CrashNoticeDetail>(CRASH_NOTICE_EVENT, { detail: { bundle } }),
  );
}
