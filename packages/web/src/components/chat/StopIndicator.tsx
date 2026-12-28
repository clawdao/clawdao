/**
 * v1.0.33 / fix-32 W4 — 「停止」指示器的两个形态（气泡内脚注 / 消息间分隔线）。
 *
 * ## 为什么拆出来
 *
 * `ChatBubble.tsx` 原本已 786 行（硬门槛 800）⇒ fix-32 给停止脚注加
 * 「正在停止 / 未送达」两档文案后顶破了门槛 ⇒ 按仓库纪律**拆分**，
 * 而不是往 `.file-length-exempt` 里加一条（豁免清单的纪律是「每条都要带
 * 理由」，而「本来就快超了」不算理由）。
 *
 * ⭐ `ChatBubble.tsx` 里保留 **re-export**，⇒ 既有 import 路径
 * （`from '../ChatBubble'`）**全部不用改**。
 *
 * ## 语义（fix-32 W4）
 *
 * `note` 覆盖默认文案，三档：
 * - 不传 ⇒ 「在此处停止」（既有行为**逐字不变**）；
 * - `'正在停止…'` ⇒ 请求已发出，**还没**拿到后台回话；
 * - `'⚠️ 停止请求未送达…'` ⇒ **读不到**后端的回话。
 *
 * ⭐ 纪律：**没拿到后端回话之前不许说「已停」**；
 * 也**不许**把「读不到」说成「已停」。
 *
 * @module components/chat/StopIndicator
 */

import React from 'react';
import { StopIcon } from '@heroicons/react/24/outline';

export interface StopFootnoteProps {
  /** 停止时刻（ISO 字符串）。 */
  at: string;
  /**
   * plan 065 Δ237 决定 ⑥ —— 官方网关下点「停止」仍会计费，
   * 传 `true` 时 footnote 追加一句告知。
   *
   * ⚠️ 传不进来就**不显示**：宁可少说，也不能对自有 Key 的
   * 用户谎报收费（那条路径 abort 是真生效的，Δ227 实测）。
   */
  chargeNote?: boolean;
  /** fix-32 W4 —— 覆盖默认文案的补充说明（见文件头）。 */
  note?: string;
}

/**
 * 气泡下方的停止脚注（Plan 19 stage 2 — 不覆盖正文，只在下方追加）。
 */
export const StopFootnote: React.FC<StopFootnoteProps> = ({
  at,
  chargeNote = false,
  note,
}) => (
  <div className="mt-1 flex items-center gap-1 text-[11px] text-claude-textTertiary select-none">
    <StopIcon className="w-3 h-3 text-red-500" />
    <span>{note ? `⏹ ${note}` : `⏹ 在此处停止`} · {new Date(at).toLocaleTimeString()}</span>
    {chargeNote ? (
      <span
        data-testid="stop-footnote-charge-note"
        className="ml-1 text-claude-textTertiary"
      >
        · 本次已生成的算力仍会照常计费
      </span>
    ) : null}
  </div>
);

/**
 * 消息**之间**的停止指示（v1.0.27-pi bug 022 follow-up）。
 *
 * 布局：一条细横线 + 居中的「⏹ 在此处停止」⇒ 视觉上与普通气泡页脚不同
 * （无圆角卡片、无内边距），用户一眼能看出它指的是**两条消息之间的空隙**
 * （即那次取消动作），而不是下一条消息的内容。
 */
export const MessageStopSeparator: React.FC<{ at: string; note?: string }> = ({
  at,
  note,
}) => (
  <div
    className="my-2 flex items-center gap-2 select-none"
    data-testid="message-stop-separator"
    title="上一条消息被停止于此时间点"
  >
    <div className="flex-1 border-t border-claude-border" />
    <div className="flex items-center gap-1 text-[11px] text-claude-textTertiary">
      <StopIcon className="w-3 h-3 text-red-500" />
      <span>{note ? `⏹ ${note}` : '⏹ 在此处停止'} · {new Date(at).toLocaleTimeString()}</span>
    </div>
    <div className="flex-1 border-t border-claude-border" />
  </div>
);
