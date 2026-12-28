/**
 * SessionVolumePill — v1.0.32（2026-09-29 用户反馈第二轮）
 *
 * 会话**体积**预警药丸：会话存储撑大时在「token 药丸」与「产物药丸」
 * 之间亮一颗，提示用户开新会话。
 *
 * ── 为什么看体积而不是 token 百分比（第一版做错过）────────────────
 * v1 第一版用 `selectTokenPercent`（上下文占用率）当触发条件，用户当场
 * 指出方向不对：让输入法变慢的是**会话文件体积**，不是上下文配额占用。
 * 上下文没占满（85%）的会话照样卡，占满 100% 的短会话反而不卡。
 *
 * 这里改用 `SessionTokenUsage.chars` —— sidecar `token-count.ts` 算出的
 * **compaction-folded 有效上下文字符数**，也就是这个会话真正背着多少
 * 文本。它随会话长度单调增长，正是渲染成本与"要不要开新会话"的真实
 * 依据。数据已经在 `tokenUsage.bySession[key].chars` 里（同一个 5s
 * 轮询顺带带回，服务端有 `(mtimeMs,size)` 缓存），**不新增任何请求**。
 *
 * ── 真正的卡顿根因在别处，已修 ─────────────────────────────────────
 * "会话越长输入法越慢"的根因不是体积本身，而是 `MemoChatBubble` 的
 * `React.memo` 被内联 `footer` prop 击穿 —— 每次按键都重跑全部可见
 * 气泡的 ReactMarkdown。已在 ceo-chat.tsx / SessionPanel 修掉，回归
 * 证据见 `components/__tests__/ChatBubbleMemo.perf.test.tsx`。
 * 本药丸是修完之后剩下的"体积确实大了，建议换个会话"的温和提示，
 * 不再是性能告警。
 *
 * ── 位置 / 形态 ─────────────────────────────────────────────────────
 * 由宿主插在 `<TokenUsageStrip />` 与 `<SessionArtifactPill />` 之间
 * （三者同行、居中），不是独立一行。未达阈值返回 null，不占任何空间。
 * 长度只用**颜色**表达，按钮只有一个「新建会话」——点下去就是建新会话，
 * 新会话从 0 字开始，药丸自然消失，所以不需要额外的「忽略」按钮。
 *
 * @module components/chat/SessionVolumePill
 */

import React from 'react';
import { useSelector } from 'react-redux';
import { ExclamationTriangleIcon, SparklesIcon } from '@heroicons/react/24/outline';
import type { RootState } from '../../store';
import { selectTokenUsage } from '../../store/slices/tokenUsage.slice';

/** 约 10 万 token 的有效上下文 —— 开始值得提醒开新会话。 */
export const SESSION_VOLUME_WARN_CHARS = 400_000;
/** 约 30 万 token —— 明显该换了。 */
export const SESSION_VOLUME_DANGER_CHARS = 1_200_000;

export type SessionVolumeSeverity = 'ok' | 'warn' | 'danger';

export function severityForChars(chars: number): SessionVolumeSeverity {
  if (chars >= SESSION_VOLUME_DANGER_CHARS) return 'danger';
  if (chars >= SESSION_VOLUME_WARN_CHARS) return 'warn';
  return 'ok';
}

/** 人类可读的体积。文案只进 title，不占药丸宽度。 */
export function formatVolume(chars: number): string {
  if (chars >= 1_000_000) return `${(chars / 1_000_000).toFixed(1)}M 字符`;
  if (chars >= 1000) return `${Math.round(chars / 1000)}k 字符`;
  return `${chars} 字符`;
}

// v1.0.32 用户图 2 —— 沿用 token 药丸那条结论：浅色主题上 tinted 底 +
// 浅色字糊成一团。统一浅灰底、深色字，长度只用图标 + 边框颜色表达。
const SEVERITY_CLASSES: Record<Exclude<SessionVolumeSeverity, 'ok'>, string> = {
  warn: 'border-amber-500/60 hover:border-amber-500',
  danger: 'border-orange-600/70 hover:border-orange-600',
};

const SEVERITY_ICON_CLASSES: Record<Exclude<SessionVolumeSeverity, 'ok'>, string> = {
  warn: 'text-amber-600',
  danger: 'text-orange-600',
};

interface SessionVolumePillProps {
  /** 与 TokenUsageStrip 同一个 key（CEO 走 toCeoSessionKey 归一后的值）。 */
  sessionKey?: string | null;
  /** 触发「新建会话」。缺省则整条不渲染 —— 没有出口的提醒没有意义。 */
  onNewSession?: () => void;
}

export const SessionVolumePill: React.FC<SessionVolumePillProps> = ({
  sessionKey,
  onNewSession,
}) => {
  const chars = useSelector((state: RootState) =>
    sessionKey ? (selectTokenUsage(state, sessionKey)?.chars ?? 0) : 0,
  );
  const severity = severityForChars(chars);

  if (!sessionKey || !onNewSession || severity === 'ok') return null;

  return (
    <div className="flex justify-center select-none" data-session-volume={severity}>
      <button
        type="button"
        onClick={onNewSession}
        title={
          `当前会话正文约 ${formatVolume(chars)}，已偏长。\n` +
          '开一个新会话可以显著减轻每次输入时的渲染负担，历史记录仍在。'
        }
        aria-label={`会话正文约 ${formatVolume(chars)}，建议新建会话`}
        className={
          'inline-flex items-center gap-1.5 rounded-full border bg-claude-surfaceInset/80 shadow-sm px-2.5 py-1 ' +
          'text-xs font-medium text-claude-text transition-all hover:shadow ' +
          SEVERITY_CLASSES[severity]
        }
      >
        <ExclamationTriangleIcon className={`w-3.5 h-3.5 shrink-0 ${SEVERITY_ICON_CLASSES[severity]}`} />
        <SparklesIcon className="w-3 h-3 shrink-0 text-claude-textTertiary" />
        <span className="whitespace-nowrap">新建会话</span>
      </button>
    </div>
  );
};
