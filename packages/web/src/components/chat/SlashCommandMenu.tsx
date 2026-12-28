/**
 * components/chat/SlashCommandMenu.tsx — v1.0.27 v7
 *
 * Slash-command palette for chat inputs. Type `/` in the textarea
 * to summon the menu, pick a command, the menu collapses and the
 * command runs immediately. Mirrors Codex's `/` menu (参考
 * codex-rs/tui/src/slash_command.rs) + ClawDao 自己的扩展。
 *
 * Commands available（v1.0.27 v7 — 对齐 codex 设计 + 当前 ClawDao 能力）：
 *   /new        — create a fresh session
 *   /resume     — show the resume picker
 *   /name X     — rename the current session (codex: Rename)
 *   /goal X     — set/update this session's active goal (codex: Goal) — 单选 + 6 态状态机
 *   /goal clear — clear the active goal
 *   /model X    — switch the underlying model (codex: Model)
 *   /fork       — branch the current session at the last leaf
 *   /clone      — duplicate the current session
 *   /compact    — compress older turns into a summary
 *   /export     — dump the session as JSON
 *   /approve    — toggle 始终授权 (codex: Approve / AutoReview)
 *   /status     — show current session + active goal + usage
 *   /share      — placeholder until GitHub gist is wired up (D3)
 *
 * 删除（v6 → v7）：
 *   /tree — 不在 codex，不在主流 chat 工具，已被"任务"小图标 + 侧边栏承担
 *
 * The menu is purely presentational — each handler is a `() => void`
 * the host component supplies, so this file does not own sidecar
 * calls and is trivially unit-testable.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightCircleIcon,
  ArrowsPointingOutIcon,
  BeakerIcon,
  CheckBadgeIcon,
  CommandLineIcon,
  DocumentDuplicateIcon,
  InformationCircleIcon,
  PencilIcon,
  ScissorsIcon,
  ShareIcon,
  StarIcon,
} from '@heroicons/react/24/outline';

export type SlashCommandId =
  | 'new'
  | 'resume'
  | 'name'
  | 'goal'
  | 'model'
  | 'fork'
  | 'clone'
  | 'compact'
  | 'export'
  | 'approve'
  | 'status'
  | 'share';

export interface SlashCommand {
  id: SlashCommandId | string;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Optional subcommand argument (e.g. model name for `/model X`). */
  arg?: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { id: 'new', label: '/new', description: '创建新会话', icon: BeakerIcon },
  { id: 'resume', label: '/resume', description: '恢复历史会话', icon: ArrowRightCircleIcon },
  { id: 'name', label: '/name <新标题>', description: '重命名当前会话', icon: PencilIcon, arg: '新标题' },
  { id: 'goal', label: '/goal <目标>', description: '设置本会话 active 目标（codex 风格单选）', icon: StarIcon, arg: '目标' },
  { id: 'model', label: '/model <provider/modelId>', description: '切换本会话模型', icon: CommandLineIcon, arg: 'provider/modelId' },
  { id: 'fork', label: '/fork', description: '从当前 leaf 创建分支', icon: ScissorsIcon },
  { id: 'clone', label: '/clone', description: '复制当前会话', icon: DocumentDuplicateIcon },
  { id: 'compact', label: '/compact', description: '压缩历史 → 摘要', icon: ArrowsPointingOutIcon },
  { id: 'export', label: '/export', description: '导出为 JSON', icon: CommandLineIcon },
  { id: 'approve', label: '/approve', description: '切换始终授权（本会话跳过审批）', icon: CheckBadgeIcon },
  { id: 'status', label: '/status', description: '显示当前 session / goal / 用量状态', icon: InformationCircleIcon },
  { id: 'share', label: '/share', description: '分享（占位）', icon: ShareIcon },
];

export interface SlashCommandMenuProps {
  /** Current textarea value — used to detect when `/` starts a command. */
  inputValue: string;
  /** Anchor position (textarea bottom-left). */
  anchor: { left: number; top: number } | null;
  /** Run the picked command. The menu does not know what each one does. */
  onPick: (cmd: SlashCommand) => void;
  /** Close the menu (Escape, click outside, or after picking). */
  onClose: () => void;
}

/**
 * Find the `/`-prefixed token at the caret. We don't need a real
 * cursor position — only the LAST `/xxx` substring matters for
 * filtering the palette.
 */
function extractActiveCommand(input: string): string | null {
  const m = input.match(/(^|\s)\/([\w-]*)$/);
  return m ? m[2] : null;
}

export const SlashCommandMenu: React.FC<SlashCommandMenuProps> = ({
  inputValue,
  anchor,
  onPick,
  onClose,
}) => {
  const [highlight, setHighlight] = useState(0);
  const ref = useRef<HTMLDivElement | null>(null);
  const active = extractActiveCommand(inputValue);
  const visible = useMemo(() => {
    if (active === null) return [];
    const q = active.toLowerCase();
    return SLASH_COMMANDS.filter((c) => c.id.toLowerCase().includes(q));
  }, [active]);

  // Reset highlight when the active token changes (so re-typing `/tr`
  // jumps back to the first match instead of leaving the cursor on
  // `tree` from a previous filter pass).
  useEffect(() => {
    setHighlight(0);
  }, [active]);

  // Click outside → close.
  useEffect(() => {
    if (visible.length === 0) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [visible.length, onClose]);

  if (!anchor || visible.length === 0) return null;

  return (
    <div
      ref={ref}
      style={{ position: 'fixed', left: anchor.left, top: anchor.top }}
      className="z-50 w-72 max-h-80 overflow-y-auto bg-claude-surface border border-claude-border rounded-lg shadow-lg py-1 text-sm"
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setHighlight((h) => (h + 1) % visible.length);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setHighlight((h) => (h - 1 + visible.length) % visible.length);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const cmd = visible[highlight];
          if (cmd) onPick(cmd);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
      tabIndex={-1}
    >
      <div className="px-3 py-1.5 text-[11px] uppercase tracking-wide text-claude-textTertiary">
        命令（{visible.length}）
      </div>
      {visible.map((cmd, i) => {
        const Icon = cmd.icon;
        const isActive = i === highlight;
        return (
          <button
            key={cmd.id}
            onMouseEnter={() => setHighlight(i)}
            onClick={() => onPick(cmd)}
            className={`w-full text-left px-3 py-1.5 flex items-center gap-2 ${
              isActive ? 'bg-claude-accent/10 text-claude-text' : 'text-claude-textSecondary hover:bg-claude-surfaceInset'
            }`}
          >
            <Icon className="w-4 h-4 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="font-mono text-[12px]">{cmd.label}</div>
              <div className="text-[11px] text-claude-textTertiary truncate">{cmd.description}</div>
            </div>
          </button>
        );
      })}
    </div>
  );
};

export default SlashCommandMenu;
