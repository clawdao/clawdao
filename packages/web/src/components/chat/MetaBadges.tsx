/**
 * components/chat/MetaBadges.tsx — v1.0.33 / plan 077（从 ChatBubble.tsx 拆出）
 *
 * 会话级元数据徽章（压缩 / 标签 / 分支摘要 / 模型变更）。
 *
 * ⚠️ 为什么拆出来：`ChatBubble.tsx` 在 plan 077 加了「执行摘要卡」通道后
 *   撞上仓库的 **800 行硬门槛**（scripts/check-file-length.mjs）。
 *   ⇒ 拆分（而不是豁免）—— 豁免清单的纪律是「不再超阈值就要删掉」，
 *     给一个刚被我撑大的文件加豁免 = 给门禁开后门。
 *
 * v1.0.28-pi plan 20 stage 1 — surface the ChatSessionMeta block
 * (compaction / label / branch_summary / model_change) as a row of
 * folded badges BELOW the body. The host passes `meta`; ChatBubble
 * stays ignorant of where the data came from.
 *
 * v1.0.30 W3.6 重新启用：v1.0.29 fix-03 临时删除的 UI 在 W3.6 修好后回来，
 * 顺带保留数据层（chatSession.slice / ceoChat.slice / hydrateFromSidecar）
 * 完整 + sidecar JSONL 仍是真相源。
 */
import React from 'react';
import {
  ArchiveBoxIcon,
  ArrowPathIcon,
  ChevronRightIcon,
  CpuChipIcon,
  TagIcon,
} from '@heroicons/react/24/outline';
import type { ChatSessionMeta } from '../../services/chat/types';

export const MetaBadges: React.FC<{ meta: ChatSessionMeta }> = ({ meta }) => {
  // ponytail: empty meta → render nothing. Most messages won't carry
  // any badges so we keep the early-return cheap.
  const total =
    meta.compactions.length +
    meta.labels.length +
    meta.branchSummaries.length +
    meta.modelChanges.length +
    meta.thinkingLevelChanges.length;
  if (total === 0) return null;
  return (
    <details className="mt-2 text-[11px] text-claude-textSecondary">
      <summary className="cursor-pointer select-none hover:text-claude-accent transition-colors list-none inline-flex items-center gap-1">
        <ChevronRightIcon className="w-3 h-3" />
        会话元数据 ({total})
      </summary>
      <div className="mt-1 ml-4 space-y-1">
        {meta.compactions.map((c) => (
          <div key={c.id} className="flex items-center gap-1">
            <ArchiveBoxIcon className="w-3 h-3 text-claude-textTertiary shrink-0" />
            <span className="font-mono text-claude-textTertiary">
              {new Date(c.at).toLocaleString()} ·
            </span>
            <span className="truncate">已压缩 {c.tokensBefore} tokens → 摘要</span>
          </div>
        ))}
        {meta.labels.map((l) => (
          <div key={l.id} className="flex items-center gap-1">
            <TagIcon className="w-3 h-3 text-claude-textTertiary shrink-0" />
            <span className="truncate">{l.label || '(标签已清除)'}</span>
          </div>
        ))}
        {meta.branchSummaries.map((b) => (
          <div key={b.id} className="flex items-center gap-1">
            <ArrowPathIcon className="w-3 h-3 text-claude-textTertiary shrink-0" />
            <span className="truncate">{b.summary || '(分支摘要)'}</span>
          </div>
        ))}
        {meta.modelChanges.map((m) => (
          <div key={m.id} className="flex items-center gap-1">
            <CpuChipIcon className="w-3 h-3 text-claude-textTertiary shrink-0" />
            <span className="truncate font-mono">
              {m.provider}/{m.modelId}
            </span>
          </div>
        ))}
      </div>
    </details>
  );
};

export default MetaBadges;
