/**
 * SpaceTidyArchive —— 整理面板「已保留 / 已删除」两个页签的内容
 * （plan 166 §4.26，文件状态机的另外两态）。
 *
 * 从 `SpaceTidyPanel.tsx` 拆出（文件长度硬阈值）。
 * - 已保留：本机决定（↩ 重新处理）+ AI 提案（服务端状态，不可撤销 —— 如实写明）；
 * - 已删除：只列本面板移入的条目；还原走垃圾箱面板（30 天内）。
 */

import React from 'react';
import { formatTime, KIND_LABELS, label } from '../../services/space/spaceTidyShared';
import type { TidyDecisionEntry } from '../../services/space/tidyDecisions';
import type { SpaceAiProposal } from '../../services/space/spaceAiOrganize';

interface Props {
  tab: 'kept' | 'trashed';
  keptLocal: [string, TidyDecisionEntry][];
  trashedLocal: [string, TidyDecisionEntry][];
  /** AI 提案里已决定（acknowledged / applied / legacy ignored）⇒ 状态上都是「保留」。 */
  keptAi: SpaceAiProposal[];
  onUndecide: (path: string) => void;
  onOpenFile?: (relPath: string) => void;
  onOpenTrash?: () => void;
}

const SpaceTidyArchive: React.FC<Props> = ({
  tab,
  keptLocal,
  trashedLocal,
  keptAi,
  onUndecide,
  onOpenFile,
  onOpenTrash,
}) => {
  if (tab === 'kept') {
    return (
      <div className="p-2">
        {keptLocal.length === 0 && keptAi.length === 0 ? (
          <div className="p-2 text-xs text-claude-textSecondary">还没有保留过任何条目。</div>
        ) : (
          <ul className="divide-y divide-claude-border">
            {keptLocal.map(([path, e]) => (
              <li key={path} className="p-2 flex items-center gap-2" data-testid="tidy-kept-row">
                <div className="flex-1 min-w-0">
                  <button
                    onClick={() => onOpenFile?.(path)}
                    disabled={!onOpenFile}
                    className="text-xs text-claude-text truncate block max-w-full text-left hover:underline disabled:no-underline disabled:cursor-default"
                    title={path}
                  >
                    📄 {path}
                  </button>
                  <div className="text-[11px] text-claude-textSecondary">
                    {e.src === 'rule' ? '规则层' : 'AI'} · 决定于 {formatTime(e.at || null)}
                  </div>
                </div>
                <button
                  onClick={() => onUndecide(path)}
                  className="px-2 py-1 text-xs rounded border border-claude-border text-claude-textSecondary hover:text-claude-text"
                  title="撤销保留决定，这条回到待处理"
                >
                  ↩ 重新处理
                </button>
              </li>
            ))}
            {keptAi.map((p) => (
              <li key={p.id} className="p-2" data-testid="tidy-kept-row">
                <div className="text-xs text-claude-text">
                  {p.title}
                  <span className="ml-1 rounded bg-claude-border/40 px-1 text-[10px] text-claude-textSecondary">
                    AI · {label(KIND_LABELS, p.kind)}
                  </span>
                </div>
                <div className="text-[11px] text-claude-textSecondary">
                  {p.status === 'applied' ? '已写入' : '已保留（文件未动）'} · {p.files.join('、')}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="px-2 py-1 text-[11px] text-claude-textSecondary">
          保留过的文件 / 提案不会再出现在待处理里。AI 提案的决定记录在服务端，不能撤销。
        </div>
      </div>
    );
  }
  return (
    <div className="p-2">
      {trashedLocal.length === 0 ? (
        <div className="p-2 text-xs text-claude-textSecondary">
          本面板还没有移入垃圾箱的条目。
        </div>
      ) : (
        <ul className="divide-y divide-claude-border">
          {trashedLocal.map(([path, e]) => (
            <li key={path} className="p-2" data-testid="tidy-trashed-row">
              <div className="text-xs text-claude-text truncate" title={path}>
                🗑 {path}
              </div>
              <div className="text-[11px] text-claude-textSecondary">
                {e.src === 'rule' ? '规则层' : 'AI'} · 移入于 {formatTime(e.at || null)} ·
                在垃圾箱保留 30 天
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="px-2 py-1 flex items-center gap-2 text-[11px] text-claude-textSecondary">
        <span>还原请在垃圾箱面板操作（30 天内）。</span>
        {onOpenTrash && (
          <button
            onClick={onOpenTrash}
            className="px-2 py-0.5 rounded border border-claude-border text-claude-textSecondary hover:text-claude-text"
          >
            打开垃圾箱
          </button>
        )}
      </div>
    </div>
  );
};

export default SpaceTidyArchive;
