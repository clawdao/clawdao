/**
 * DiscoverTab — 「发现」Tab（v1.0.34 · plan 117：**创意 › 应用 › 反馈** 闭环 + 右侧栏）
 *
 * 切换背景：
 * - v2 是 ClawDao 内置的演示市场（marketplace-browser + projectDiscovery 静态数据）
 * - v3 接入 DDN-Hub Marketplace（mobile/src/pages/marketplace/*），通过 iframe 嵌入
 *
 * ddn-hub 内部全部使用原生 Taro 页面，本入口是 ClawDao 项目唯一允许的 WebView 嵌入。
 * 用户在本页面内完成浏览/详情/安装，流程与 ddn-hub Mobile 保持一致。
 *
 * 保留 props.onInstall 接口（向后兼容 ProjectsPage 调用）。
 * 真实安装发生在 ddn-hub 内部，父组件 onInstall 回调不再触发（已废弃但保留接口）。
 *
 * v1.0.32 — 页签引导：
 *   市场内容在 iframe 里，父窗口的 querySelector **永远命中不了内部元素**，
 *   所以本页引导的锚点只能落在「外层容器 + 页面自己的头部条」上，文案必须
 *   在外部把 iframe 内的操作讲清楚，而不是指望高亮某个 iframe 里的按钮。
 *
 * ⭐ v1.0.34 / plan 099 §22 —— 「反馈 / 创意」**不是**独立顶级 Tab：
 *   ddn-hub plan 018 §1.2 ⑬ 要求它们归入左侧栏「发现」分组；clawdao 的「发现」本身是单页
 *   ⇒ 落成**页内分段切换**，不新增顶级导航项（守卫 G7）。
 *
 * ⭐⭐ v1.0.34 / plan 117 —— 用户 2026-11-13 桌面端截图批注三条：
 *   ① **顺序改成 创意 › 应用 › 反馈**（原「市场 / 反馈 / 创意」），
 *      **样式用箭头**（面包屑式 `创意 › 应用 › 反馈`）——
 *      语义是产品闭环：**有了创意产生应用，应用产生反馈，反馈改进应用**；
 *      「市场」这一段**内容不变**，只是改名叫「应用」（用户 2026-11-13 拍板）。
 *   ② **错误只显示人话**：不要把 `{"error":"…"}` 这种 JSON 甩给用户（见
 *      `services/gatewayError.ts`）。
 *   ③ **右侧栏**：老板 / 员工页已有文件浏览栏，发现页也常驻一列
 *      （文件 / 内容 两个页签，点列表行在「内容」里打开）。
 */

import React, { useCallback, useState, useRef } from 'react';
import { ChevronRightIcon } from '@heroicons/react/24/outline';

import { DdnHubMarketplaceView } from '../../marketplace/ddn-hub-marketplace';
import GuideHelpButton from '../../../components/onboarding/GuideHelpButton';
// ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
import { usePageContextMenu } from '../../../features/contextMenu/usePageContextMenu';
import { writeClipboard } from '../../../features/contextMenu/editOps';
import { FeedbackSegment } from '../../../features/feedback/components/FeedbackSegment';
import { IdeasSegment } from '../../../features/feedback/components/IdeasSegment';
import type { IdeaDetailAction } from '../../../features/feedback/components/SelectionPanel';
import type { DiscoverSelection, FeedbackIdea, FeedbackIssue } from '../../../features/feedback/types';
import { DiscoverSidePanel } from './DiscoverSidePanel';

type DiscoverSegment = 'ideas' | 'apps' | 'feedback';

export interface DiscoverTabProps {
  onInstall: (project: {
    name: string;
    description: string;
    path: string;
    sourceType: 'git' | 'downloaded';
    sourceUrl: string;
    tags: string[];
    author?: string;
    version: string;
  }) => void;
}

/**
 * ⭐ 分段顺序 = **闭环顺序**：创意 → 应用 → 反馈（用户 2026-11-13 拍板）。
 *
 * ⚠️ key 用语义名而不是历史 key：`market` 已改叫 `apps`（内容仍是 ddn-hub 市场），
 *   `ideas` / `feedback` 不变 ⇒ 旧测试的 `discover-segment-market` 断言要跟着改。
 */
const SEGMENTS: Array<{ key: DiscoverSegment; label: string }> = [
  { key: 'ideas', label: '创意' },
  { key: 'apps', label: '应用' },
  { key: 'feedback', label: '反馈' },
];

/** 每段的一句话说明（**用户语言**，不讲接口）。 */
const SEGMENT_NOTES: Record<DiscoverSegment, string> = {
  ideas: '闭环第一步：大家提想法 —— 认领一条就为你建一个项目',
  apps: '闭环第二步：浏览并安装数字员工模板与项目 —— 安装后落成本地项目',
  feedback: '闭环第三步：反馈队列 —— 认领之后就能开工，进展都在这里回报',
};

export const DiscoverTab: React.FC<DiscoverTabProps> = ({ onInstall: _onInstall }) => {
  // ⚠️ 默认落在**应用**（= 原「市场」）—— 不是「创意」：
  //   页内引导（`onboarding/tours/discover.tour.json`）的前两步锚在
  //   `discover.market` / `discover.install`（**只存在于应用段的 iframe 容器上**）
  //   ⇒ 默认段改了，引导的前两步就会失去高亮目标。
  //   ⇒ 「顺序」是用户要的（创意 › 应用 › 反馈），**默认落在哪一段**没被要求 ⇒ 不动。
  const [segment, setSegment] = useState<DiscoverSegment>('apps');
  /**
   * ⭐ v1.0.35 / plan 123 —— **默认收起右栏**（用户 2026-11-16 批注③：
   * 「发现 页面，不要默认打开右侧栏」）。
   *
   * ⚠️ 点列表行 / 点创意标题时**仍会自动展开**右栏（那是用户主动要看内容）。
   */
  const [panelOpen, setPanelOpen] = useState(false);
  const [selection, setSelection] = useState<DiscoverSelection | null>(null);
  /**
   * ⭐ plan 199 —— 创意详情「行动区」的真实动作由创意列表执行（单一机制）：
   *   列表把处理函数登记进来，右侧详情只发动作意图。
   */
  const ideaDetailActionRef = useRef<((action: IdeaDetailAction, idea: FeedbackIdea) => void) | null>(null);
  const registerIdeaDetailAction = useCallback(
    (handler: (action: IdeaDetailAction, idea: FeedbackIdea) => void) => {
      ideaDetailActionRef.current = handler;
    },
    [],
  );
  const handleIdeaAction = useCallback((action: IdeaDetailAction, idea: FeedbackIdea) => {
    ideaDetailActionRef.current?.(action, idea);
  }, []);

  /** 点列表行 ⇒ 在右栏「内容」页签打开。 */
  const selectIdea = useCallback((idea: FeedbackIdea) => {
    setSelection({ kind: 'idea', idea });
    setPanelOpen(true);
  }, []);

  const selectIssue = useCallback((issue: FeedbackIssue) => {
    setSelection({ kind: 'issue', issue });
    setPanelOpen(true);
  }, []);

  // ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
  const rootRef = useRef<HTMLDivElement>(null);
  usePageContextMenu(rootRef, {
    id: 'discover',
    items: [
      {
        id: 'discover.copyPageText',
        label: '复制本页文本',
        icon: 'copy',
        onSelect: () => {
          void writeClipboard(rootRef.current?.innerText ?? '');
        },
      },
    ],
  });

  return (
    <div ref={rootRef} className="h-full w-full flex flex-col bg-claude-bg">
      {/* 页面头部：分段切换（创意 › 应用 › 反馈）+ 页签引导入口 + 右栏开关 */}
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-claude-border bg-claude-surface">
        <div className="min-w-0">
          <h1 className="text-sm font-semibold text-claude-text">发现</h1>
          <p data-guide-id="discover.note" className="text-xs text-claude-textSecondary mt-0.5">
            {SEGMENT_NOTES[segment]}
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {/* ⭐ 箭头样式（面包屑式）：创意 › 应用 › 反馈 */}
          <div className="flex items-center gap-1" data-testid="discover-segments">
            {SEGMENTS.map((item, index) => (
              <React.Fragment key={item.key}>
                {index > 0 ? (
                  <ChevronRightIcon
                    className="w-3.5 h-3.5 text-claude-textTertiary shrink-0"
                    aria-hidden="true"
                    data-testid="discover-segment-separator"
                  />
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setSegment(item.key);
                    // ⭐ 换段 ⇒ 右栏的「内容」作废（上一段的东西不该留在这一段的右栏里）。
                    setSelection(null);
                  }}
                  aria-selected={segment === item.key}
                  data-testid={`discover-segment-${item.key}`}
                  className={`px-1.5 py-1 rounded text-[12px] whitespace-nowrap transition-colors ${
                    segment === item.key
                      ? 'text-claude-accent font-semibold'
                      : 'text-claude-textSecondary hover:text-claude-text'
                  }`}
                >
                  {item.label}
                </button>
              </React.Fragment>
            ))}
          </div>
          {/* v1.0.32 — 页签引导入口。走 window bus → OnboardingGuideHost。 */}
          <GuideHelpButton featureKey="discover" />
          {/* ⭐ 右栏开关（老板页那枚 macOS 侧栏图标，这里自带一份小的）。 */}
          <button
            type="button"
            onClick={() => setPanelOpen(open => !open)}
            data-testid="discover-panel-toggle"
            data-panel-open={panelOpen ? 'true' : 'false'}
            title={panelOpen ? '收起右侧栏' : '展开右侧栏'}
            aria-label={panelOpen ? '收起右侧栏' : '展开右侧栏'}
            className="w-7 h-7 inline-flex items-center justify-center rounded-md text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text transition-colors"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-4 h-4"
              aria-hidden="true"
            >
              <rect x="3" y="4" width="18" height="16" rx="2.5" />
              <line x1="15" y1="4" x2="15" y2="20" />
            </svg>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {segment === 'apps' ? (
            /* ddn-hub 应用市场 WebView 嵌入视图（指向 admin Umi /marketplace，桌面级样式） */
            <div data-guide-id="discover.market" className="flex-1 min-h-0 relative">
              <DdnHubMarketplaceView path="/marketplace" className="w-full h-full" />
              {/* 安装动作发生在 iframe 内部，这里只能锚外层容器 */}
              <div data-guide-id="discover.install" className="pointer-events-none absolute inset-x-0 bottom-0 h-0" aria-hidden />
            </div>
          ) : segment === 'feedback' ? (
            <div className="flex-1 min-h-0 overflow-hidden">
              <FeedbackSegment onSelectIssue={selectIssue} />
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <IdeasSegment onSelectIdea={selectIdea} onRegisterDetailAction={registerIdeaDetailAction} />
            </div>
          )}
        </div>

        {panelOpen ? (
          <DiscoverSidePanel
            selection={selection}
            onClose={() => setPanelOpen(false)}
            onIdeaAction={handleIdeaAction}
          />
        ) : null}
      </div>
    </div>
  );
};

export default DiscoverTab;
