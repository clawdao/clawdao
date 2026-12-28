/**
 * `components/SettingsPanel/VoiceCard.tsx` —— 语音设置页的**统一卡片壳**。
 *
 * ## 为什么要有它（plan 197 §28，2026-12-26 用户真机批注）
 *
 * 用户对「语音识别」设置页的三条批注：①「页面有点复杂，普通用户不知道它们
 * 是干什么的」；②「样式不统一」；③「相同功能没有选择性配置」。
 *
 * ⇒ 修复分三层：
 *   1. **壳统一**：所有语音设置卡片共用这一个壳（同样的标题字号、间距、
 *      边框），并强制每张卡有一句「这卡是干什么的」说明 —— 普通用户看得懂；
 *   2. 内容去重：STT / 本地模型 / VAD 三块重复的「当前用哪个」合并进
 *      `VoiceTab` 的「语音输入」状态行（见 VoiceTab）；
 *   3. 专业项折叠：语言 / 唿醒词 / VAD 收进「高级设置」（默认收起）。
 *
 * ⭐ 折叠态默认**收起**但内容仍然渲染（用 `hidden` 而不是条件卸载）⇒
 *   折叠不销毁子组件状态（测试录音的 hook 状态、输入框草稿都不丢）。
 */

import React, { useState } from 'react';

export interface VoiceCardProps {
  /** 卡片标题（名词，例如「语音输入」）。 */
  title: string;
  /** 一句话说明：这张卡管什么、什么时候需要动它。 */
  hint?: string;
  /** 可折叠（高级设置用）。 */
  collapsible?: boolean;
  /** 初始是否展开（仅 `collapsible` 时生效）。 */
  defaultOpen?: boolean;
  /** 右侧自定义徽标区（如「推荐」chip）。 */
  badge?: React.ReactNode;
  children: React.ReactNode;
}

export const VoiceCard: React.FC<VoiceCardProps> = ({
  title,
  hint,
  collapsible = false,
  defaultOpen = true,
  badge,
  children,
}) => {
  const [open, setOpen] = useState(defaultOpen);
  const header = (
    <div
      className={`flex items-center justify-between gap-2 ${collapsible ? 'cursor-pointer select-none' : ''} mb-1`}
      onClick={collapsible ? () => setOpen((v) => !v) : undefined}
      role={collapsible ? 'button' : undefined}
      data-testid={collapsible ? 'voice-card-toggle' : undefined}
    >
      <div className="flex items-center gap-2">
        <h3 className="text-base font-medium text-claude-text">{title}</h3>
        {badge}
      </div>
      {collapsible && (
        <span
          className={`text-claude-textSecondary text-sm transition-transform ${open ? 'rotate-90' : ''}`}
          aria-hidden
        >
          ›
        </span>
      )}
    </div>
  );

  return (
    <section className="bg-claude-surface rounded-lg border border-claude-border p-4" data-testid="voice-card">
      {header}
      {hint && <p className="text-xs text-claude-textSecondary mb-4">{hint}</p>}
      {!hint && <div className="mb-3" />}
      {/* ⭐ 折叠用 `hidden` 保状态，不卸载子树。 */}
      <div className={collapsible && !open ? 'hidden' : ''}>{children}</div>
    </section>
  );
};

export default VoiceCard;
