/**
 * DreamingTab/index.tsx — 梦境 Tab 子视图路由（v1.0.28 U6）。
 *
 * 默认进「场景」子视图；顶部二级分段控件（场景 / 日记 / 信号）切换。
 * 数据统一由 useDreaming 持有（进入 Tab + 手动刷新按钮，无轮询）。
 */

import React, { useState } from 'react';
import { useDreaming } from './useDreaming';
import { SceneView } from './SceneView';
import { DiaryView } from './DiaryView';
import { SignalsView } from './SignalsView';

type DreamingSubview = 'scene' | 'diary' | 'signals';

const SUBVIEWS: Array<{ key: DreamingSubview; label: string }> = [
  { key: 'scene', label: '场景' },
  { key: 'diary', label: '日记' },
  { key: 'signals', label: '信号' },
];

export const DreamingTab: React.FC = () => {
  const d = useDreaming();
  const [subview, setSubview] = useState<DreamingSubview>('scene');

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg border border-claude-border bg-claude-surface p-1">
          {SUBVIEWS.map((s) => (
            <button
              type="button"
              key={s.key}
              aria-pressed={subview === s.key}
              onClick={() => setSubview(s.key)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                subview === s.key
                  ? 'bg-claude-accent text-white'
                  : 'text-claude-textSecondary hover:bg-claude-surfaceInset hover:text-claude-text'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void d.refresh()}
          disabled={d.loading}
          className="rounded-lg border border-claude-border bg-claude-surface px-3 py-1.5 text-xs font-medium text-claude-text transition-colors hover:bg-claude-surfaceInset disabled:opacity-50"
        >
          {d.loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {d.error && (
        <div
          className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-300"
          role="alert"
        >
          梦境状态加载失败:{d.error}
        </div>
      )}

      {subview === 'scene' && (
        <SceneView
          status={d.status}
          settings={d.settings}
          loading={d.loading}
          onUpdateSettings={d.updateSettings}
        />
      )}
      {subview === 'diary' && (
        <DiaryView diary={d.diary} loading={d.loading} onRefresh={() => void d.refresh()} />
      )}
      {subview === 'signals' && (
        <SignalsView
          status={d.status}
          loading={d.loading}
          confirmBusy={d.confirmBusy}
          onConfirm={d.confirmItem}
          onReject={d.rejectItem}
        />
      )}
    </div>
  );
};

export default DreamingTab;
