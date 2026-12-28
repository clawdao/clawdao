/**
 * ChatInputMoreMenu — v1.0.34 / plan 094 W2
 *
 * 输入框工具条右侧的「**＋更多**」入口 —— 2026-11-06 用户批注 ②：
 * 「把这些按钮收进『+更多』」。
 *
 * 批注前，工具条右侧常驻 4 个按钮（📎 上传 / 📁 上传文件夹 / 💡思考 / 🔒授权），
 * 而「＋更多」里**只有**「目标 / 浏览器操控」2 项 —— 常用的上传与思考反而在外面，
 * 把工具条挤成一排。现在：
 *
 *   ┌──────────────────────────────────────────────┐
 *   │ 📎 上传文件 / 图片                             │
 *   │ 📁 上传整个文件夹                             │
 *   │ 🔒 始终授权        [toggle]                   │
 *   │ ────────────────────────────────────────────  │
 *   │ ◎ 目标                                       │
 *   │ ▤ 浏览器操控        [toggle]                  │
 *   │ 🖥 电脑操控         [toggle]                  │  ⭐ plan 197 §24
 *   └──────────────────────────────────────────────┘
 *
 * ⭐ **只改渲染位置，不改任何回调**：所有 props / onClick 与批注前逐字一致，
 * 只是从「工具条常驻」搬进「弹层里」。
 *
 * ⚠️⭐ **v1.0.35 / plan 133 —— 「思考」已从本菜单移除**（用户 2026-11-19 批注③）：
 *   「删除 更多 按钮里的『思考』选择按钮，**因为在模型选择里已经有了**」。
 *
 *   ① **重复**：老板页的 composer 里，模型 chip（`CurrentModelBadge variant="composer"`）
 *      打开的 `ModelPickerPopover` 里**已经有**「推理强度（effort）」7 档
 *      ⇒ 同一个东西有两个落点 ⇒ 改一个忘了另一个 = 真相分裂。
 *   ② **第二份档位表**：本文件曾自己维护一份 `THINK_LEVELS`，与
 *      `ModelPickerPopover.EFFORT_LEVELS` **逐字重复** ⇒ 违反单一机制
 *      （coding-standards §10）⇒ 本次删除顺带**消灭了这份重复**。
 *   ③ 员工会话（`SessionPanel`）没有模型 chip ⇒ 它的思考入口由宿主
 *      （`SessionPanel` 自己挂 effort 芯片）提供，仍是**同一个** `ModelPickerPopover`。
 *
 * @module components/common/ChatInputMoreMenu
 */
import React, { useState } from 'react';
import { PaperClipIcon, FolderOpenIcon } from '@heroicons/react/24/solid';

export interface ChatInputMoreMenuProps {
  /** Paperclip — 上传文件 / 图片（`useAttachmentPicker.pickFiles`）。 */
  onPickFiles: () => void;
  /** 上传整个文件夹（Tauri-only）。不传则不渲染该项。 */
  onPickFolder?: () => void;
  /** 回合进行中时禁用可点击项。 */
  disabled?: boolean;
  /** 始终授权 toggle 状态。 */
  alwaysApproveOn?: boolean;
  /** 始终授权 toggle 点击。 */
  onToggleAlwaysApprove?: () => void;
  /** 目标状态（active goal 存在 = true）。 */
  goalOn?: boolean;
  /** 「目标」点击 — host 复用输入框进目标模式。 */
  onOpenGoalMode?: () => void;
  /** 清除目标（goal 存在时额外暴露「清除」入口）。 */
  onClearGoal?: () => void;
  /** 浏览器操控 toggle 状态。 */
  browserOn?: boolean;
  /** 浏览器操控 toggle 点击。 */
  onToggleBrowser?: () => void;
  /** ⭐ plan 197 §24 —— 电脑操控 toggle 状态（computer_use_* 桌面工具）。 */
  computerOn?: boolean;
  /** ⭐ 电脑操控 toggle 点击。 */
  onToggleComputer?: () => void;
  /** ⭐ 电脑操控副标题（探测到权限不足 / 平台不支持时给原因）。 */
  computerHint?: string;
}

const MENU_ITEM =
  'w-full px-3 py-1.5 flex items-center gap-2 hover:bg-claude-surfaceInset text-left';

export const ChatInputMoreMenu: React.FC<ChatInputMoreMenuProps> = ({
  onPickFiles,
  onPickFolder,
  disabled,
  alwaysApproveOn = false,
  onToggleAlwaysApprove,
  goalOn = false,
  onOpenGoalMode,
  onClearGoal,
  browserOn = false,
  onToggleBrowser,
  computerOn = false,
  onToggleComputer,
  computerHint,
}) => {
  // 「＋更多」popover 状态（内部管，不外暴露 —— 与批注前同款）。
  const [moreOpen, setMoreOpen] = useState(false);

  const closeMore = () => {
    setMoreOpen(false);
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setMoreOpen((s) => !s)}
        className={`h-8 px-2.5 rounded-full flex items-center gap-1.5 transition-colors text-[12px] font-medium ${
          moreOpen
            ? 'bg-claude-accent text-white'
            : 'text-claude-textSecondary hover:text-claude-text border border-claude-border'
        }`}
        title="更多（上传 / 授权 / 目标 / 浏览器操控 / 电脑操控）"
        aria-label="更多"
        aria-expanded={moreOpen}
        data-testid="chat-input-more-trigger"
      >
        <svg
          className="w-3.5 h-3.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
        <span>更多</span>
      </button>

      {moreOpen && (
        <div
          className="absolute bottom-full right-0 mb-2 w-60 bg-claude-surface border border-claude-border rounded-lg shadow-lg py-1.5 text-sm z-30"
          onClick={(e) => e.stopPropagation()}
          data-testid="chat-input-more-menu"
        >
          {/* 1. 📎 上传文件 / 图片（批注前是工具条上的常驻按钮）*/}
          <button
            type="button"
            onClick={() => {
              onPickFiles();
              closeMore();
            }}
            disabled={disabled}
            className={`${MENU_ITEM} disabled:opacity-50`}
            data-testid="chat-input-more-pick-files"
          >
            <PaperClipIcon className="w-4 h-4 shrink-0 text-claude-textSecondary" />
            <span className="flex-1">上传文件 / 图片</span>
          </button>

          {/* 2. 📁 上传整个文件夹（Tauri-only；不传 onPickFolder 则不渲染）*/}
          {onPickFolder && (
            <button
              type="button"
              onClick={() => {
                onPickFolder();
                closeMore();
              }}
              disabled={disabled}
              className={`${MENU_ITEM} disabled:opacity-50`}
              data-testid="chat-input-more-pick-folder"
            >
              <FolderOpenIcon className="w-4 h-4 shrink-0 text-claude-textSecondary" />
              <span className="flex-1">上传整个文件夹</span>
            </button>
          )}

          {/* 3. 🔓 始终授权 toggle（Icon + 文字 + 颜色变化）*/}
          <button
            type="button"
            onClick={onToggleAlwaysApprove}
            disabled={disabled || !onToggleAlwaysApprove}
            className={`${MENU_ITEM} disabled:opacity-50`}
            title={alwaysApproveOn ? '已开启始终授权，不再弹窗询问' : '当前授权：主动弹窗询问'}
            aria-label={alwaysApproveOn ? '始终授权 已开' : '始终授权 已关'}
            data-testid="chat-input-more-always-approve"
          >
            {alwaysApproveOn ? (
              <svg
                className="w-4 h-4 shrink-0 text-claude-textSecondary"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 9.9-1" />
              </svg>
            ) : (
              <svg
                className="w-4 h-4 shrink-0 text-claude-textSecondary"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
              </svg>
            )}
            <span className="flex-1">
              <span className="block">始终授权</span>
              <span className="block text-[11px] text-claude-textTertiary">
                {alwaysApproveOn ? '不再弹窗询问' : '当前授权：主动弹窗询问'}
              </span>
            </span>
            <span
              className={`w-8 h-4 rounded-full transition-colors shrink-0 relative ${
                alwaysApproveOn ? 'bg-claude-accent' : 'bg-claude-border'
              }`}
              aria-hidden="true"
            >
              <span
                className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-all ${
                  alwaysApproveOn ? 'left-[18px]' : 'left-0.5'
                }`}
              />
            </span>
          </button>

          <div className="border-t border-claude-borderLight my-1" />

          {/* 4. ◎ 目标 —— 点击复用输入框进目标模式（不弹模态）。*/}
          <button
            type="button"
            onClick={() => {
              onOpenGoalMode?.();
              closeMore();
            }}
            className={MENU_ITEM}
            data-testid="chat-input-more-goal"
          >
            <svg
              className="w-4 h-4 shrink-0 text-claude-textSecondary"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
            >
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="5" />
              <circle cx="12" cy="12" r="1" fill="currentColor" />
            </svg>
            <span className="flex-1">
              <span className="block text-claude-text">目标</span>
              <span className="block text-[11px] text-claude-textTertiary">
                {goalOn ? '点开在输入框编辑' : '点开在输入框设置目标'}
              </span>
            </span>
          </button>

          {/* 5. ▤ 浏览器操控 toggle */}
          <button
            type="button"
            onClick={() => {
              onToggleBrowser?.();
              closeMore();
            }}
            className={MENU_ITEM}
            data-testid="chat-input-more-browser"
          >
            <svg
              className="w-4 h-4 shrink-0 text-claude-textSecondary"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
            >
              <rect x="3" y="3" width="18" height="14" rx="2" />
              <path d="M3 7h18" />
            </svg>
            <span className="flex-1">
              <span className="block text-claude-text">浏览器操控</span>
              <span className="block text-[11px] text-claude-textTertiary">
                允许 LLM 调 browser-* 工具
              </span>
            </span>
            <span
              className={`w-8 h-4 rounded-full transition-colors shrink-0 relative ${
                browserOn ? 'bg-claude-accent' : 'bg-claude-border'
              }`}
              aria-hidden="true"
            >
              <span
                className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-all ${
                  browserOn ? 'left-[18px]' : 'left-0.5'
                }`}
              />
            </span>
          </button>

          {/* 6. 🖥 电脑操控 toggle（plan 197 §19 B 线 / §24） */}
          <button
            type="button"
            onClick={() => {
              onToggleComputer?.();
              closeMore();
            }}
            className={MENU_ITEM}
            title={computerHint ?? '允许 LLM 调 computer_use_* 桌面工具（写操作仍需人工确认）'}
            aria-label={computerOn ? '电脑操控 已开' : '电脑操控 已关'}
            data-testid="chat-input-more-computer"
          >
            <svg
              className="w-4 h-4 shrink-0 text-claude-textSecondary"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="2" y="3" width="20" height="14" rx="2" />
              <path d="M8 21h8M12 17v4" />
            </svg>
            <span className="flex-1">
              <span className="block text-claude-text">电脑操控</span>
              <span className="block text-[11px] text-claude-textTertiary">
                {computerHint ?? '允许 LLM 调 computer_use_* 桌面工具'}
              </span>
            </span>
            <span
              className={`w-8 h-4 rounded-full transition-colors shrink-0 relative ${
                computerOn ? 'bg-claude-accent' : 'bg-claude-border'
              }`}
              aria-hidden="true"
            >
              <span
                className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-all ${
                  computerOn ? 'left-[18px]' : 'left-0.5'
                }`}
              />
            </span>
          </button>

          {/* 清除目标 —— 仅在目标存在时出现（不可逆，二次确认由 host 负责）。*/}
          {goalOn && onClearGoal && (
            <button
              type="button"
              onClick={() => {
                onClearGoal();
                closeMore();
              }}
              className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-red-500/10 text-red-600 text-left"
              data-testid="clear-goal-from-more"
            >
              <svg
                className="w-4 h-4 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
              </svg>
              <span className="flex-1">
                <span className="block">清除目标</span>
                <span className="block text-[11px] opacity-70">不可逆，二次确认</span>
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default ChatInputMoreMenu;
