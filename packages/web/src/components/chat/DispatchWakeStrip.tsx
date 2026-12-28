/**
 * `components/chat/DispatchWakeStrip.tsx` —— 「派工结果回流」的**系统细条**。
 *
 * ⭐⭐ v1.0.36 / plan 146。
 *
 * ## 为什么不是普通气泡
 *
 * 唤醒消息在 LLM 侧**必须**是「用户消息」（CEO 的回合只认这一种输入通道）⇒
 * 以前它就长成一条**右对齐、用用户身份渲染**的气泡 ⇒ 用户看着像
 * 「有人（员工？系统？）给 CEO 下了一道指令」
 * （真机反馈 2026-11-23：「感觉员工重新发了一条指令让 CEO 执行」）。
 *
 * ⇒ 现在：渲染成一条**居中的细条** ⇒ 一眼就知道「这是系统替你续的」，
 *   而对话流读起来是「派工 → 员工回报 → CEO 接着往下做」（同一个 CEO 在推进）。
 *
 * ⚠️ 本组件**只负责呈现**；「这条消息是不是唤醒回流」的判定在
 *   `services/chat/dispatchWake.ts` 的 `parseWakeNotice()`（**唯一真相源**）。
 *
 * @module components/chat/DispatchWakeStrip
 */

import React from 'react';
import type { WakeNoticeInfo } from '../../services/chat/dispatchWake';

export const DispatchWakeStrip: React.FC<{ notice: WakeNoticeInfo }> = ({ notice }) => (
  <div className="my-1.5 flex justify-center" data-testid="dispatch-wake-strip">
    <div
      className="inline-flex max-w-[90%] items-center gap-1.5 rounded-full border border-claude-border bg-claude-surfaceInset px-2.5 py-1 text-[11px] leading-none text-claude-textTertiary"
      title="系统在后台替你续跑了一轮（派工结果已回流）"
    >
      <span aria-hidden="true">⏱</span>
      <span>自动续跑</span>
      {/* ⭐ 词组要读得通：「自动续跑 · Zuckerberg 的派工已完成」 */}
      <span className="text-claude-textSecondary">
        {notice.employeeName} 的派工{notice.verdict}
      </span>
    </div>
  </div>
);

export default DispatchWakeStrip;
