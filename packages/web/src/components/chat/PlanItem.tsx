/**
 * v1.0.26 — PlanItem（plan 30 §6.2 / Stage B B-2）。
 *
 * 单行 step 渲染：pending（灰）/ in_progress（蓝粗体）/ completed（绿+删除线）。
 * step 文本支持 Markdown 行内代码（`code`）；其中形如文件路径的代码段
 * 渲染为可点击链接（决策 TDL-5），点击后用系统默认程序打开。
 *
 * @module components/chat/PlanItem
 */

import React from 'react';
import type { StepStatus } from '@clawdao/shared-types';
import { openPath } from '@tauri-apps/plugin-opener';

const STATUS_ICON: Record<StepStatus, string> = {
  pending: '○',
  in_progress: '◉',
  completed: '✓',
};

const STATUS_CLASS: Record<StepStatus, string> = {
  pending: 'text-claude-textTertiary',
  in_progress: 'text-claude-accent font-semibold',
  completed: 'text-emerald-600 line-through',
};

/** 判定 code span 是否形如文件路径（`src/foo/bar.ts` 这类）。 */
export function looksLikeFilePath(text: string): boolean {
  return /^[\w./-]+\/[\w./-]+\.[A-Za-z0-9]+$/.test(text) && !text.includes(' ');
}

/** 把 step 文本按反引号切成 [文本 | code] 片段。 */
export function splitInlineCode(text: string): Array<{ code: boolean; text: string }> {
  const parts: Array<{ code: boolean; text: string }> = [];
  const regex = /`([^`]+)`/g;
  let last = 0;
  for (const match of text.matchAll(regex)) {
    const idx = match.index ?? 0;
    if (idx > last) parts.push({ code: false, text: text.slice(last, idx) });
    parts.push({ code: true, text: match[1] });
    last = idx + match[0].length;
  }
  if (last < text.length) parts.push({ code: false, text: text.slice(last) });
  return parts;
}

interface Props {
  step: string;
  status: StepStatus;
}

export const PlanItem: React.FC<Props> = ({ step, status }) => {
  const segments = splitInlineCode(step);
  return (
    <li className={`flex items-baseline gap-2 py-1 text-sm ${STATUS_CLASS[status]}`}>
      <span className="shrink-0 w-5 text-center select-none" aria-hidden>
        {STATUS_ICON[status]}
      </span>
      <span className="min-w-0 break-words">
        {segments.map((seg, i) => {
          if (!seg.code) return <React.Fragment key={i}>{seg.text}</React.Fragment>;
          if (looksLikeFilePath(seg.text)) {
            return (
              <button
                key={i}
                onClick={(e) => {
                  e.stopPropagation();
                  void openPath(seg.text).catch(() => undefined);
                }}
                className="font-mono text-xs px-1 rounded bg-claude-accent/10 text-claude-accent hover:underline"
                title={`打开 ${seg.text}`}
              >
                {seg.text}
              </button>
            );
          }
          return (
            <code
              key={i}
              className="font-mono text-xs px-1 rounded bg-claude-border/60 text-claude-text"
            >
              {seg.text}
            </code>
          );
        })}
      </span>
    </li>
  );
};
