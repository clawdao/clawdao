/**
 * GuideHelpButton — 「本页引导」入口（v1.0.32 分页签引导）。
 *
 * 每个 Tab 页头部挂一个，点了就播该页的 tour。事件走已有的
 * `clawdao:show-guide` window bus（`onboarding/guideEvents.ts`），
 * 由 `OnboardingGuideHost` 统一消费 —— 与 `llm-setup` 那条手动
 * 触发链完全同构，渲染层不直接依赖 antd Tour。
 *
 * 为什么不直接把 <Tour> 挂在按钮上：
 *   - tour 的频控 / audience / 手动 replay 逻辑已经在 host 里，
 *     复制一份就是 §10「单一机制」违规；
 *   - 页签切换会卸载页面组件，挂在本地的 state 会被一起卸载，
 *     而 host 在 App 顶层常驻。
 */
import React from 'react';
import { QuestionMarkCircleIcon } from '@heroicons/react/24/outline';
import { requestGuide } from '../../onboarding/guideEvents';

export interface GuideHelpButtonProps {
  /** 对应 `onboarding/tours/<featureKey>.tour.json` 的 featureKey。 */
  featureKey: string;
  className?: string;
  /** 无障碍标签，默认「本页引导」。 */
  label?: string;
}

const GuideHelpButton: React.FC<GuideHelpButtonProps> = ({
  featureKey,
  className = '',
  label = '', // 默认「本页引导」由 host 里 tour.json 的 title 决定
}) => (
  <button
    type="button"
    onClick={() => requestGuide(featureKey)}
    title={label}
    aria-label={label}
    className={[
      'inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs',
      'text-claude-textSecondary transition-colors',
      'hover:bg-claude-surfaceInset hover:text-claude-accent',
      className,
    ]
      .filter(Boolean)
      .join(' ')}
  >
    <QuestionMarkCircleIcon className="h-4 w-4" />
    <span>{label}</span>
  </button>
);

export default GuideHelpButton;
