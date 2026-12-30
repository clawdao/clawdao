/**
 * DiscoverTab — 「发现」Tab（v1.0.34 · plan 117；**v1.0.41 · plan 202 版式对齐 demo**）
 *
 * 版式（对齐 `project-hub-redesign-demo.html`）：
 *   页头：发现 + 一句说明；右侧 ClawDao 连接 chip（已连接 · 设备名）
 *   页签：胶囊页签 `创意 n ｜ 反馈 n ｜ 应用 n`（顺序 = 闭环：创意 → 反馈 → 应用）
 *   创意 / 反馈：左列表 + 右常驻详情双栏（由各自 Segment 渲染）
 *   应用：已发布内容卡片网格（`GET /api/v1/marketplace/asset`，含应用/技能/MCP/员工等）
 *
 * ⚠️ 历史说明（plan 099 / 117）：`反馈 / 创意` 不是顶级导航，而是「发现」页内分段（G7）。
 * ⚠️ 右侧栏（文件 / 内容）仍保留：**默认收起**（plan 123 用户批注③），由右上开关打开；
 *    点列表行 / 点创意标题时仍会在右栏「内容」里同步（plan 117）。
 *
 * @module apps/project/components/DiscoverTab
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';

import GuideHelpButton from '../../../components/onboarding/GuideHelpButton';
// ⭐ v1.0.37 / plan 157 —— 本页的右键菜单（基础项由宿主自动追加）。
import { usePageContextMenu } from '../../../features/contextMenu/usePageContextMenu';
import { writeClipboard } from '../../../features/contextMenu/editOps';
import { FeedbackSegment } from '../../../features/feedback/components/FeedbackSegment';
import { IdeasSegment } from '../../../features/feedback/components/IdeasSegment';
import {
  DiscoverConnectionChip,
  useDiscoverConnection,
} from '../../../features/feedback/components/DiscoverConnectionChip';
import type { IdeaDetailAction } from '../../../features/feedback/components/SelectionPanel';
import type { DiscoverSelection, FeedbackIdea, FeedbackIssue } from '../../../features/feedback/types';
import { toUserFacingError } from '../../../services/gatewayError';
import { DiscoverAppsSegment } from './DiscoverAppsSegment';
import { DiscoverSidePanel } from './DiscoverSidePanel';
import { fetchPublicMarketplaceAssets, type PublicMarketAsset } from '../services/publicMarketplaceApi';

type DiscoverSegment = 'ideas' | 'feedback' | 'apps';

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
 * ⭐ plan 202 —— 顺序对齐 demo：`创意 ｜ 反馈 ｜ 应用`（胶囊页签带计数）。
 * 旧版 plan 117 的箭头面包屑 `创意 › 应用 › 反馈` 已按 demo 设计稿替换。
 */
const SEGMENTS: Array<{ key: DiscoverSegment; label: string }> = [
  { key: 'ideas', label: '创意' },
  { key: 'feedback', label: '反馈' },
  { key: 'apps', label: '应用' },
];

/** 每段的一句话说明（**用户语言**，不讲接口）。 */
const SEGMENT_NOTES: Record<DiscoverSegment, string> = {
  ideas: '大家提出的想法，投票达标或通过审核后，会在这里变成项目。',
  feedback: '使用中遇到的问题和建议，可以认领处理，也可以交给 ClawDao 执行。',
  apps: '已发布的员工、技能、MCP 与应用会出现在这里；打开可查看详情。',
};

export const DiscoverTab: React.FC<DiscoverTabProps> = ({ onInstall: _onInstall }) => {
  /** ⭐ plan 202 —— 默认落在「创意」（demo 默认页签）。 */
  const [segment, setSegment] = useState<DiscoverSegment>('ideas');
  /**
   * ⭐ v1.0.35 / plan 123 —— **默认收起右栏**（用户 2026-11-16 批注③：
   * 「发现 页面，不要默认打开右侧栏」）。
   *
   * ⚠️ 点列表行 / 点创意标题时**仍会自动展开**右栏（那是用户主动要看内容）。
   */
  const [panelOpen, setPanelOpen] = useState(false);
  const [selection, setSelection] = useState<DiscoverSelection | null>(null);
  const [counts, setCounts] = useState<Record<DiscoverSegment, number | null>>({
    ideas: null,
    feedback: null,
    apps: null,
  });
  const [publicAssets, setPublicAssets] = useState<PublicMarketAsset[]>([]);
  const [assetsLoading, setAssetsLoading] = useState(true);
  const [assetsError, setAssetsError] = useState<string | null>(null);
  const { status: deviceStatus, connection } = useDiscoverConnection();

  /** 应用段取数（公开市场已发布内容）：计数用于页签，列表给卡片网格。 */
  const loadAssets = useCallback(async () => {
    setAssetsLoading(true);
    setAssetsError(null);
    try {
      const list = await fetchPublicMarketplaceAssets();
      setPublicAssets(list);
      setCounts(cur => ({ ...cur, apps: list.length }));
    } catch (err) {
      setAssetsError(toUserFacingError(err));
      setCounts(cur => ({ ...cur, apps: null }));
    } finally {
      setAssetsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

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

  /**
   * 点列表行 ⇒ 详情已内嵌双栏（plan 202）；这里只同步右栏「内容」的数据，
   * **不**自动展开右栏（避免点一行就弹出第二列详情）。
   */
  const selectIdea = useCallback((idea: FeedbackIdea) => {
    setSelection({ kind: 'idea', idea });
  }, []);

  const selectIssue = useCallback((issue: FeedbackIssue) => {
    setSelection({ kind: 'issue', issue });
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
      {/* 页头：发现 + 说明；右侧 ClawDao 连接 chip + 引导入口 + 右栏开关 */}
      <div className="px-5 pt-4 pb-2 shrink-0">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="min-w-0">
            <h1 className="text-[20px] font-semibold text-claude-text leading-tight">发现</h1>
            <p data-guide-id="discover.note" className="text-[12px] text-claude-textSecondary mt-1">
              {SEGMENT_NOTES[segment]}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <DiscoverConnectionChip status={deviceStatus} connection={connection} />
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

        {/* 胶囊页签：创意 n ｜ 反馈 n ｜ 应用 n */}
        <div className="mt-3 flex items-center justify-between gap-3">
          <div
            className="inline-flex items-center gap-0.5 rounded-lg bg-claude-surfaceInset p-0.5"
            data-testid="discover-segments"
            data-guide-id="discover.tabs"
            role="tablist"
            aria-label="发现分类"
          >
            {SEGMENTS.map(item => {
              const active = segment === item.key;
              const count = counts[item.key];
              const content = (
                <>
                  <span>{item.label}</span>
                  {count !== null ? (
                    <em
                      data-testid={`discover-segment-count-${item.key}`}
                      className={`not-italic text-[11px] font-normal ${active ? 'text-claude-accent/80' : 'text-claude-textTertiary'}`}
                    >
                      {count}
                    </em>
                  ) : null}
                </>
              );
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-segment={item.key}
                  data-testid={`discover-segment-${item.key}`}
                  onClick={() => {
                    setSegment(item.key);
                    // ⭐ 换段 ⇒ 右栏的「内容」作废（上一段的东西不该留在这一段的右栏里）。
                    setSelection(null);
                    if (item.key === 'apps') void loadAssets();
                  }}
                  className={`h-7 px-3.5 rounded-md text-[12.5px] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-claude-surface text-claude-accent font-semibold shadow-subtle'
                      : 'text-claude-textSecondary hover:text-claude-text'
                  }`}
                >
                  {item.key === 'apps' ? (
                    <span data-guide-id="discover.apps" className="inline-flex items-center gap-1.5">
                      {content}
                    </span>
                  ) : (
                    content
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {segment === 'apps' ? (
            /* 应用段：已发布内容卡片（公开市场资产；内嵌市场入口在员工 › 预设库） */
            <div className="flex-1 min-h-0 overflow-y-auto">
              <DiscoverAppsSegment
                assets={publicAssets}
                loading={assetsLoading}
                error={assetsError}
                onRefresh={() => void loadAssets()}
              />
            </div>
          ) : segment === 'feedback' ? (
            <div className="flex-1 min-h-0 overflow-hidden">
              <FeedbackSegment
                layout="discover"
                onSelectIssue={selectIssue}
                onCountChange={n => setCounts(cur => (cur.feedback === n ? cur : { ...cur, feedback: n }))}
              />
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto">
              <IdeasSegment
                onSelectIdea={selectIdea}
                onRegisterDetailAction={registerIdeaDetailAction}
                onCountChange={n => setCounts(cur => (cur.ideas === n ? cur : { ...cur, ideas: n }))}
              />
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
