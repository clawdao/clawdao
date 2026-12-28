/**
 * SessionSectionHeader —— 分区标签（置顶 / 应用 / 任务…，两页共享）。
 *
 * 从员工页 SessionSidebar 的私有 SectionHeader 抽出：小号大写间隔字，
 * `rightSlot` 让宿主把 hover 淡入的按钮（如「应用」区的 + 新建应用）
 * 挂在标签同一行——外层带 `group`，`rightSlot` 内可用 `group-hover:`。
 * `className` 允许宿主微调内边距（老板页列表容器自带 px-3，标签需要
 * 更小的内缩进），默认样式 = 员工页原版。
 *
 * ⭐ 批注（2026-12-13 八次）曾要求分区标签「始终显示」⇒ 做过 `sticky top-0`。
 *   ⭐⭐ 批注（2026-12-13 十二次）**撤掉吸顶**：吸顶标签的不透明底色会盖住
 *   上一段最后一行（截图里就是「那一行只剩标题、正文被切掉 + 一条空白带」= 用户说的
 *   「缝隙」）。「快速到某个类别」改由会话列底部的**导航条**
 *   （`SessionSectionIndex`）负责 ⇒ 标签回归普通流式排布，**不覆盖任何行**。
 *   `sticky` 仅作为可选开关保留（默认 false）。
 */
import React from 'react';

export interface SessionSectionHeaderProps {
  label: string;
  rightSlot?: React.ReactNode;
  className?: string;
  /**
   * 是否吸附在滚动容器顶部（**默认 false**）。
   *
   * ⚠️ 开它会用不透明底色盖住上一段的最后一行（用户批注「缝隙」）——
   * 需要「常驻类别入口」请用 `SessionSectionIndex` 导航条，不要开这个。
   */
  sticky?: boolean;
}

export const SessionSectionHeader: React.FC<SessionSectionHeaderProps> = ({
  label,
  rightSlot,
  className = 'px-3 pt-3 pb-1',
  sticky = false,
}) => (
  <div
    className={`group text-[11px] font-medium uppercase tracking-wide text-claude-textTertiary select-none flex items-center justify-between ${
      // 吸顶必须有底色，否则会话行会从标签底下透出来；列背景统一是
      // `bg-claude-surface`（见 SessionColumnShell / 老板页会话列）。
      sticky ? 'sticky top-0 z-10 bg-claude-surface' : ''
    } ${className}`}
  >
    <span>{label}</span>
    {rightSlot && <span className="flex items-center">{rightSlot}</span>}
  </div>
);

export default SessionSectionHeader;
