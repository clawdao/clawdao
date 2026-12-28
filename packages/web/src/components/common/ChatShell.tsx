/**
 * ChatShell — shared chat primitives used by both the CEO Chat panel
 * (stage/ceo-chat.tsx) and the multi-agent SessionPanel
 * (components/SessionPanel/index.tsx).
 *
 * v1.0.28-pi plan 20:
 *   stage 2b — the historical <StepRow /> + <StepList /> + ChatStep
 *     export was deleted. Both panes now render their bodies via
 *     the unified <ChatBubble /> (components/ChatBubble.tsx).
 *   stage 3 — `/` slash menu wired into the textarea (host passes
 *     `onCommand`).
 *   stage 6 — ChatInput became the Codex-style "ComposeBox" card:
 *     AttachmentRow above + textarea center + BottomToolbar (left /
 *     center / right slots) below. Send button changed from
 *     ArrowRightIcon to ArrowUpIcon.
 *
 * v1.0.27-pi bug 025 — drag-and-drop file upload (plan 20 follow-up)
 * was extended to also cover (a) **pasting** files into the textarea
 * (Cmd+V with a screenshot / Finder file in the clipboard) and
 * (b) **dragging text** onto the empty area of the card (the wrapper
 * div), which previously fell on the floor because the div isn't a
 * default text-drop target. Both paths share the host's existing
 * `onDropFiles` callback so no new prop is required at the call site.
 */
import React, { useRef, useCallback, useEffect, useState } from 'react';
import { ArrowUpIcon, StopIcon } from '@heroicons/react/24/solid';
import { SlashCommandMenu, type SlashCommand } from '../chat/SlashCommandMenu';
import {
  MentionMenu,
  activeMentionRange,
  applyMention,
  makeMentionToken,
  resolveMentionRoot,
  type MentionItem,
} from '../chat/MentionMenu';
import { AttachmentRow } from './AttachmentRow';
import type { Attachment } from '../../hooks/useAttachmentPicker';
import { isImeEnter } from '../../utils/ime';

// ── ChatInput ───────────────────────────────────────────────────────────
// ⭐ v1.0.37 / plan 153 —— 录音条（用户给的参考图样式）。
import { VoiceRecordingBar, type VoiceRecordingBarProps } from './VoiceRecordingBar';


export interface ChatInputProps {
  value: string;
  onChange: (value: string) => void;
  /** Submit handler. Disabled when `value` is empty (and no attachments). */
  onSubmit: () => void;
  /** Optional stop handler. When provided the button morphs into a stop icon while `isProcessing`. */
  onStop?: () => void;
  /**
   * v1.0.28-pi plan 20 stage 3 — slash command handler. When the
   * user types `/xxx` (and confirms with Enter from the menu), the
   * host component dispatches the command. We do NOT auto-fire on
   * the `/` keystroke — the host owns the menu visibility + UX.
   */
  onCommand?: (cmd: SlashCommand, rawText: string) => void;
  isProcessing: boolean;
  /**
   * v1.0.27 v7.5 — 目标模式：true 时输入框顶部加「🎯 目标」chip + 边框色变 +
   * placeholder 变「描述你想完成的目标」。host 在 onSubmit 时按需把 value
   * 当作 /goal 命令参数走 onCommand。onSubmit 不变（host 决定怎么 dispatch）。
   */
  goalMode?: boolean;
  /** 目标模式关闭回调（点 chip 上的 ✕ 触发） */
  onGoalModeClose?: () => void;
  /** Static placeholder. */
  placeholder?: string;
  /** Placeholder while a request is in flight (e.g. "处理中..."). */
  processingPlaceholder?: string;
  /** Optional `disabled` predicate — the input returns `disabled` when `isProcessing || disabled` is true. */
  disabled?: boolean;
  /**
   * v1.0.33-fix — 语音输入进行中。
   *
   * 此时识别文字是**实时挂在输入框里**的增量（见 `hooks/useVoiceDraft.ts`）。
   * 因为它是「已有文字 + 识别增量」拼出来的，如果允许用户同时手敲，
   * `onChange` 会把「已有文字 + 识别增量」整体写回，再叠加一次增量 ⇒
   * 识别文字重复一遍。所以语音进行中输入框只读：
   *   - textarea 变 readOnly（停止聆听后立刻恢复可编辑）；
   *   - Enter 不发送、发送按钮禁用（避免把「还没提交」的文字发出去）。
   *
   * 同时在卡片顶部渲染一条「正在聆听」提示条 —— 因为输入框里有内容时
   * placeholder 是看不见的，用户需要知道现在处于聆听状态。
   */
  voiceActive?: boolean;
  /**
   * ⭐ v1.0.37 / plan 153 —— **录音条**（图 2 样式）。
   *
   * 传了就用录音条**替换输入框**（✕ 取消 / 🎙 / 波形 / 计时 / ✓ 完成）；
   * 不传（`null` / `undefined`）⇒ 行为与从前完全一样（向后兼容）。
   */
  voiceRecording?: VoiceRecordingBarProps | null;
  /** max-height for auto-resize. Default 200. */
  maxHeight?: number;
  /** Translate hook for the submit button aria — defaults to 「发送」 / 「停止」. */
  labels?: { submit?: string; stop?: string; inputAria?: string };

  // ── v1.0.28-pi plan 20 stage 6 — Codex-style attachments + toolbar slots ──
  /** Pending attachments (managed by `useAttachmentPicker` on the host). */
  attachments?: Attachment[];
  /** Remove one attachment (host removes from its state, picker re-renders). */
  onAttachmentRemove?: (id: string) => void;
  /**
   * plan 20 follow-up — drag-and-drop upload. Host wires this to
   * `useAttachmentPicker().addAttachments` (or its `handleBrowserChange`
   * equivalent). When omitted, drag-and-drop silently no-ops, so old
   * call sites keep working without a flag.
   *
   * v1.0.27-pi bug 025 — the same callback is also invoked when the
   * user **pastes** files into the textarea (e.g. screenshot from
   * clipboard, file copied in Finder then Cmd+V). Text-only pastes
   * are still handled by the browser's default behaviour. The
   * payload type is `FileList | File[]` for both drop and paste so
   * the host stays agnostic to the source.
   */
  onDropFiles?: (files: FileList | File[]) => void;
  /**
   * v1.0.29 (fix-01 / ADR-039 / W3) — Internal drag-and-drop
   * callback. Fires when a FileList inside the dock
   * (`application/x-clawdao-file` MIME) drops a file or a
   * directory onto the input. Hosted attachments go through
   * the same picker as `onDropFiles`; directories are read
   * recursively with a 200-file / 6-level cap (see
   * `useAttachmentPicker`).
   *
   * When omitted, internal drags silently no-op (the JSON
   * payload is never read or inserted into the prompt).
   */
  onDropInternalEntries?: (payloads: import('../../services/appDock/dragPayload').ClawDaoDragPayload[]) => void;
  // ── v1.0.32 — `@` 资源选择器 ──
  /** 会话 id。用来把 `@` 的文件根解析到该会话绑定的项目目录。 */
  sessionId?: string;
  /**
   * 当前应用的 id。**必须传** —— CEO 会话不在 `state.session.sessions`
   * 里（住 `ceoChat.sessions`），只给 sessionId 会一路落到默认工作区
   * `~/ClawDao/`，「项目文件」就变成列工作区根而不是当前应用目录。
   */
  projectId?: string | null;
  /**
   * 「添加本地文件 / 添加本地文件夹」两个动作项 —— 宿主传
   * `useAttachmentPicker` 的 `pickFiles` / `pickFolder`。不传则不渲染。
   */
  onPickFiles?: () => void;
  onPickFolder?: () => void;
  /** Rendered in the BottomToolbar's left slot — mic / paperclip icons. */
  leftToolbar?: React.ReactNode;
  /** Rendered in the BottomToolbar's center slot — selector chips. */
  centerToolbar?: React.ReactNode;
  /** Rendered in the BottomToolbar's right slot — model picker. */
  rightToolbar?: React.ReactNode;
  /**
   * v1.0.30 — Rendered between the quick-command chips and the input
   * card. Used by the CEO chat to slot the `TokenUsageStrip` (compact
   * pill) right above the input box without taking a whole row of its
   * own. Defaults to nothing.
   */
  inputAccessory?: React.ReactNode;
}

/**
 * Multi-line chat textbox with auto-resize, Enter-to-submit, and a
 * send/stop button. Used by both the CEO chat and the SessionPanel
 * to keep the input UX identical.
 */
export const ChatInput: React.FC<ChatInputProps> = ({
  value,
  onChange,
  onSubmit,
  onStop,
  onCommand,
  isProcessing,
  goalMode,
  onGoalModeClose,
  placeholder,
  processingPlaceholder,
  leftToolbar,
  centerToolbar,
  rightToolbar,
  attachments,
  onAttachmentRemove,
  onDropFiles,
  onDropInternalEntries,
  sessionId,
  projectId,
  onPickFiles,
  onPickFolder,
  inputAccessory,
  disabled,
  voiceActive = false,
  voiceRecording = null,
  maxHeight = 200,
  labels,
}) => {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const submitLabel = labels?.submit ?? '发送';
  const stopLabel = labels?.stop ?? '停止';

  // ponytail: drag-and-drop overlay state. The dragCounter ref is the
  // standard pattern for nested children — dragenter/leave fires on
  // every child crossing the cursor, so a raw boolean flickers.
  // Increment on enter, decrement on leave; show overlay when > 0.
  const [isDragActive, setIsDragActive] = useState(false);
  const dragCounter = useRef(0);

  // v1.0.28-pi plan 20 stage 3 — `/` command menu visibility + anchor.
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashAnchor, setSlashAnchor] = useState<{ left: number; top: number } | null>(null);

  // ── v1.0.32 — `@` 资源选择器 ──
  // 与 `/` 菜单共用「fixed 定位 + 输入框上方弹出」这套（最初实现见
  // SlashCommandMenu，codex 的 `mentions_v2` 也是弹在 composer 上方）。
  // 唯一的区别：`@` 认**光标**位置而不是整串末尾 —— `@` 常出现在句中，
  // 拿整串末尾当锚点会在光标不在尾部时插错地方。
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionAnchor, setMentionAnchor] = useState<{ left: number; top: number } | null>(null);
  const [mentionRoot, setMentionRoot] = useState<string | null>(null);
  const mentionVisible = mentionQuery !== null;
  // 两个菜单互斥：`@a/b` 同时匹配 `/` 的尾正则，不挡的话会叠两层。
  const slashVisible =
    !!onCommand && slashOpen && !mentionVisible && /\/(?:[\w-]*)?$/.test(value);

  const menuAnchor = useCallback(
    (el: HTMLElement | null): { left: number; top: number } | null => {
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      // 优先向上弹；离视口顶部太近（面板刚打开、输入框贴着顶）才向下。
      const MENU_MAX_H = 320;
      const overflowTop = rect.top - MENU_MAX_H - 4;
      return { left: rect.left, top: overflowTop < 8 ? rect.bottom + 4 : overflowTop };
    },
    [],
  );

  useEffect(() => {
    if (!slashVisible) return;
    setSlashAnchor(menuAnchor(ref.current));
  }, [slashVisible, value, menuAnchor]);

  useEffect(() => {
    if (!mentionVisible) return;
    setMentionAnchor(menuAnchor(ref.current));
  }, [mentionVisible, mentionQuery, menuAnchor]);

  // 会话工作目录（该会话绑定的应用，没有则回落默认工作区）。
  useEffect(() => {
    let alive = true;
    void resolveMentionRoot({ sessionId, projectId }).then((p) => {
      if (alive) setMentionRoot(p);
    });
    return () => {
      alive = false;
    };
  }, [sessionId, projectId]);

  /** 按 textarea 的实时光标重算 `@token`。打字 / 移动光标后都要调。 */
  const syncMention = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    const range = activeMentionRange(el.value, el.selectionStart ?? 0);
    setMentionQuery(range ? range.query : null);
  }, []);

  const handleMentionPick = useCallback(
    (item: MentionItem) => {
      setMentionQuery(null);
      // 动作项（添加本地文件/文件夹）直接执行，不往输入框里塞东西。
      if (item.run) {
        item.run();
        return;
      }
      if (!item.insert) return;
      const el = ref.current;
      const next = applyMention(value, el?.selectionStart ?? value.length, item.insert);
      onChange(next.text);
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(next.caret, next.caret);
      });
    },
    [value, onChange],
  );

  /** 往光标处插一批 `@xxx ` token（拖拽落点用，没有已键入的 `@` 可替换）。 */
  const insertMentionText = useCallback(
    (paths: string[]) => {
      if (paths.length === 0) return;
      const el = ref.current;
      const caret = el?.selectionStart ?? value.length;
      const token = paths.map(makeMentionToken).join('');
      onChange(value.slice(0, caret) + token + value.slice(caret));
      const at = caret + token.length;
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(at, at);
      });
    },
    [value, onChange],
  );

  // ponytail: trigger a re-measure when the textarea's prefilled value
  // changes externally (e.g. STT transcript arrives).
  useEffect(() => {
    if (!ref.current) return;
    const el = ref.current;
    el.style.height = 'auto';
    const newHeight = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${newHeight}px`;
    el.style.overflowY = newHeight >= maxHeight ? 'auto' : 'hidden';
  }, [value, maxHeight]);

  const handleKey = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Escape' && slashVisible) {
        e.preventDefault();
        setSlashOpen(false);
        return;
      }
      if (e.key === 'Escape' && mentionVisible) {
        // 菜单自己也在 document capture 上收 Esc；这条是 items 为空、
        // 菜单没渲染时的兜底。
        e.preventDefault();
        setMentionQuery(null);
        return;
      }
      // ↑↓/Enter/Tab 由 MentionMenu 的 capture 监听吃掉（焦点在 textarea，
      // 菜单 div 自己的 onKeyDown 收不到）。这里只处理左右移动光标 —— 光标
      // 可能移出/移入 `@token`，下一帧按新光标重算。
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && mentionVisible) {
        const el = ref.current;
        requestAnimationFrame(() => syncMention(el));
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        // v1.0.28 — IME composition gate。v1.0.35 收紧:只判 isComposing
        // 在 macOS WKWebView 里挡不住(Tauri 外壳组字时这一位是 false),
        // 具体判定见 utils/ime.ts。
        if (isImeEnter(e)) return;
        e.preventDefault();
        // v1.0.33-fix — 语音进行中不发送：识别文字此刻还挂在显示值上，
        // 宿主侧的输入框值未必已经包含它，发出去会漏字。停止聆听后自动可发。
        if (voiceActive) return;
        // v1.0.27-pi bug 022 — typing while isProcessing is now
        // allowed. Enter submits the next message, which the host
        // (useCeoChat / chatWithCharacter) routes with
        // `streamingBehavior: 'followUp'` so the SDK queues it
        // instead of 500'ing. Without this, the user has to wait
        // for the current turn to finish before they can start
        // typing their next thought — the textarea is editable
        // now, but Enter was still blocked, which defeated the
        // whole "edit-while-running" affordance.
        if (!value.trim() && (attachments?.length ?? 0) === 0) return;
        onSubmit();
      }
    },
    [slashVisible, value, onSubmit, attachments, voiceActive],
  );

  // ponytail: canSubmit now treats attachments as a valid non-empty
  // payload (user picked files but hasn't typed text yet).
  //
  // v1.0.27-pi bug 022 — the previous `!isProcessing` gate meant the
  // submit button was permanently disabled mid-turn. The new
  // behaviour: while isProcessing, the button morphs between STOP
  // (when input is empty) and SEND (when input has content). The
  // submit path then lands in useCeoChat.send which auto-detects
  // the busy state and retries with `streamingBehavior: 'followUp'`.
  const hasContent = !!value.trim() || (attachments?.length ?? 0) > 0;
  // isProcessing && !hasContent  → user hasn't typed yet → STOP
  // isProcessing && hasContent   → user typed while running → SEND (queue)
  // !isProcessing && hasContent  → fresh message → SEND
  // !isProcessing && !hasContent → empty idle → disabled
  const showStop = isProcessing && !hasContent;
  const canSubmit = hasContent && !isProcessing && !disabled;

  const handleChange = (next: string, el: HTMLTextAreaElement | null) => {
    onChange(next);
    syncMention(el);
    if (!onCommand) return;
    // `@` 菜单开着时不抢 `/`（`@a/b` 两个正则都命中）。
    if (/\/(?:[\w-]*)?$/.test(next) && !activeMentionRange(next, el?.selectionStart ?? 0)) {
      setSlashOpen(true);
    } else if (slashOpen) {
      setSlashOpen(false);
    }
  };

  // ponytail: both CEO Chat and SessionPanel migrated to the new
  // `leftToolbar` / `centerToolbar` / `rightToolbar` slot props in
  // plan 20 stage 6.6 / 6.7. Legacy `leftSlot` / `rightSlot` were
  // removed from this interface.

  // ponytail: drag-and-drop file upload. The four handlers live on
  // the outer wrapper so quick-commands + the Codex card both accept
  // drops — matches Codex's "drop anywhere in the compose area"
  // affordance. Filter to actual file drags (some browsers emit
  // dragenter with `types=['text/plain']` for in-page text drops)
  // so we don't light up the overlay for non-file drags.
  //
  // v1.0.27-pi bug 025 — text drops on the **wrapper** (not the
  // textarea itself) used to be silently dropped because the
  // wrapper `<div>` isn't a default text-drop target. The fix is
  // to detect a non-file drop, read the `text/plain` payload, and
  // splice it into the textarea at the current cursor. Drops that
  // land directly on the textarea are still handled by the
  // browser's default (insert at cursor) — the new path is a
  // fallback for the empty area of the card.
  //
  // v1.0.29 (W3) — also recognise the internal drag protocol
  // (`application/x-clawdao-file`) so the dock's FileList can drop
  // file / directory payloads into the chat without going through
  // the OS clipboard and without the JSON-leak bug.
  const CLAWDAO_FILE_MIME = 'application/x-clawdao-file';
  const isExternalFileDrag = (e: React.DragEvent<HTMLElement>) =>
    e.dataTransfer.types.includes('Files');
  const isInternalFileDrag = (e: React.DragEvent<HTMLElement>) =>
    e.dataTransfer.types.includes(CLAWDAO_FILE_MIME);
  const isAnyFileDrag = (e: React.DragEvent<HTMLElement>) =>
    isExternalFileDrag(e) || isInternalFileDrag(e);

  const handleDragEnter = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!isAnyFileDrag(e)) return;
    e.preventDefault();
    dragCounter.current += 1;
    if (dragCounter.current === 1) setIsDragActive(true);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!isAnyFileDrag(e)) return;
    // ponytail: preventDefault here is REQUIRED — without it the
    // browser refuses to fire `drop`. The handler is a no-op other
    // than preventing default + setting the dropEffect cursor.
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!isAnyFileDrag(e)) return;
    e.preventDefault();
    dragCounter.current = Math.max(0, dragCounter.current - 1);
    if (dragCounter.current === 0) setIsDragActive(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    // Internal drag (dock FileList) — payload is JSON via the
    // dedicated MIME. We never fall through to the text branch;
    // the custom MIME is the contract.
    if (isInternalFileDrag(e)) {
      e.preventDefault();
      dragCounter.current = 0;
      setIsDragActive(false);
      const raw = e.dataTransfer.getData(CLAWDAO_FILE_MIME);
      if (!raw) return;
      // Lazy-load to avoid pulling the protocol into the
      // CEO-chat entry point when no dock is mounted.
      void import('../../services/appDock/dragPayload').then(
        ({ decodeDragPayload }) => {
          const decoded = decodeDragPayload(raw);
          if (!decoded || decoded.length === 0) return;
          // 拖进来的东西落两处，缺一不可：
          //   1. 图片 → 附件 chip（vision 直传要 base64，只给路径模型看不见图）
          //   2. 每一个（含图片、含文件夹）→ 输入框里一个 `@相对路径` 链接
          //
          // 2026-10-01 用户反馈：原先只有非图片走链接，图片只落 chip，
          // 拖完图输入框里空空的，看不出「到底拖的是哪个文件」。链接是
          // 「拖了什么」的可见回执，附件是「模型怎么读」的通道，两个都要。
          //
          // 文件夹没有「图片文件夹」这回事，只有链接。
          const isImage = (p: { isDir: boolean; name: string }) =>
            !p.isDir && /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(p.name);
          const images = decoded.filter(isImage);
          if (images.length > 0) onDropInternalEntries?.(images);
          // rootPath 就是会话根 → 用协议里已经算好的相对路径；
          // 跨 scope 拖的（比如从「空间」拖到某个应用会话）才拼绝对
          // 路径，否则模型拿着一个相对路径会在错误的根下找不到。
          const shown = decoded.map((p) =>
            mentionRoot && p.rootPath === mentionRoot
              ? p.path
              : `${p.rootPath.replace(/\/+$/, '')}/${p.path}`,
          );
          insertMentionText(shown);
        },
      );
      return;
    }
    // External file drag — same behaviour as before bug 025.
    if (isExternalFileDrag(e)) {
      if (!onDropFiles) return;
      e.preventDefault();
      dragCounter.current = 0;
      setIsDragActive(false);
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      onDropFiles(files);
      return;
    }
    // Text branch — fires only when the drop lands on the wrapper
    // itself (e.g. the gap between textarea and toolbar). When the
    // user drops directly on the <textarea>, the browser's default
    // text-insert behaviour already runs in the at-target phase and
    // we must NOT preventDefault (it would cancel that insertion).
    const target = e.target as HTMLElement | null;
    if (target?.tagName === 'TEXTAREA') return;
    const text = e.dataTransfer.getData('text/plain');
    if (!text) return;
    e.preventDefault();
    const ta = ref.current;
    if (!ta) {
      onChange(value + text);
      return;
    }
    ta.focus();
    const start = ta.selectionStart ?? value.length;
    const end = ta.selectionEnd ?? value.length;
    const next = value.slice(0, start) + text + value.slice(end);
    onChange(next);
    // Restore cursor after the inserted text on the next frame so
    // React has committed the new value to the DOM.
    const cursor = start + text.length;
    requestAnimationFrame(() => {
      ta.setSelectionRange(cursor, cursor);
    });
  }, [onDropFiles, onDropInternalEntries, value, onChange, mentionRoot, insertMentionText]);

  // ponytail: paste handler on the textarea. The browser's default
  // behaviour inserts text/plain; we intercept the file branch and
  // route it through `onDropFiles` so screenshots / Finder copies
  // (Cmd+V after copying a file) become attachments instead of being
  // silently dropped. Text-only pastes keep the default behaviour.
  //
  // v1.0.27-pi bug 025 — without this, pasting a screenshot from the
  // clipboard (or any non-text File payload) was a no-op: the textarea
  // ignored it and no attachment landed in the picker. Users hit this
  // when sharing a quick image to the agent — the natural mental
  // model is "Cmd+V = attach", and we now honour it.
  //
  // When the clipboard carries both files AND text (rare — e.g. an OS
  // that bundles the filename as text), we prefer files only and
  // discard the text. This matches Slack/Discord and avoids the
  // "filename leaked into the prompt" surprise users hit when they
  // Cmd+V a file from Finder on macOS.
  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onDropFiles) return;
    const files = e.clipboardData?.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    onDropFiles(files);
  }, [onDropFiles]);

  return (
    <div
      className="flex flex-col gap-2 relative"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* v1.0.30 — Input accessory slot (CEO mounts TokenUsageStrip here). */}
      {inputAccessory}

      {/* Codex card */}
      <div
        // 提示词模板弹窗按这个锚点对齐底边（见 PromptTemplatePicker.anchorBottom）
        data-composer-card
        className={`rounded-2xl border bg-claude-surface shadow-sm p-3 flex flex-col gap-2 transition-colors ${
          isDragActive
            ? 'border-claude-accent ring-2 ring-claude-accent/30 bg-claude-accent/5'
            : goalMode
              ? 'border-claude-accent ring-1 ring-claude-accent/30'
              : 'border-claude-border'
        }`}
      >
        {/* v1.0.27 v7.5 — 目标模式 chip：顶部「🎯 目标」 + ✕（inline 复用输入框）*/}
        {goalMode && (
          <div
            data-testid="chat-input-goal-mode"
            className="flex items-center gap-1.5 px-2 py-1 bg-claude-accent/10 border border-claude-accent/30 rounded-md text-[11px] font-medium text-claude-accent"
          >
            <svg
              className="w-3 h-3"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="9" />
              <circle cx="12" cy="12" r="5" />
              <circle cx="12" cy="12" r="1" fill="currentColor" />
            </svg>
            <span>目标模式</span>
            <span className="text-claude-textTertiary">· Enter 直接设为 active goal</span>
            {onGoalModeClose && (
              <button
                type="button"
                onClick={onGoalModeClose}
                className="ml-auto w-4 h-4 rounded flex items-center justify-center hover:bg-claude-accent/20"
                title="退出目标模式"
                aria-label="退出目标模式"
              >
                <svg
                  className="w-2.5 h-2.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2.5}
                >
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        )}

        {/* v1.0.33-fix — 语音进行中的提示条。输入框里有内容（识别文字）时
            placeholder 是看不见的，所以必须有一条显式提示，否则用户不知道
            「框里那行字是正在识别出来的、还没定稿」。 */}
        {voiceActive && !voiceRecording && (
          <div
            data-testid="chat-input-voice-active"
            className="flex items-center gap-1.5 px-2 py-1 bg-red-500/10 border border-red-500/30 rounded-md text-[11px] font-medium text-red-500"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
            <span>正在聆听…</span>
            <span className="text-claude-textTertiary font-normal">
              · 识别文字会直接写进输入框，再次点击麦克风停止
            </span>
          </div>
        )}

        {/* Attachment preview row — only renders when pending attachments exist. */}
        {attachments && attachments.length > 0 && (
          <AttachmentRow
            attachments={attachments}
            onRemove={(id) => onAttachmentRemove?.(id)}
          />
        )}

        {/* ⭐ v1.0.37 / plan 153 —— **录音条**（图 2 的样式）。
            位置：替换原来那条红色「正在聆听…」提示条（输入框正上方）。
            ⭐ 输入框**保留** —— 因为实时识别出来的文字要显示在里面
              （用户 2026-11-26：「自动翻译文字并输入到输入框里」）。 */}
        {voiceRecording && <VoiceRecordingBar {...voiceRecording} />}

        {/* Textarea row */}
        <div className="flex gap-2 items-end relative">
          <textarea
            ref={ref}
            value={value}
            onChange={(e) => handleChange(e.target.value, e.target)}
            onKeyDown={handleKey}
            // v1.0.27-pi bug 025 — paste handler on the textarea
            // itself. Routes clipboard files through `onDropFiles`
            // (same callback as drag-and-drop). Pure-text pastes
            // are unaffected; the handler returns early without
            // preventDefault so the browser's default insertion
            // still runs.
            onPaste={handlePaste}
            // v1.0.27 v7.5 — placeholder 三档：goalMode > processing > 默认（含 / 唤起）
            placeholder={
              goalMode
                ? '描述你想完成的目标'
                : isProcessing && processingPlaceholder && !hasContent
                  ? processingPlaceholder
                  : onCommand
                    ? `${placeholder ?? ''}${placeholder ? ' · ' : ''}输入 / 命令 · @ 引用文件`
                    : placeholder
            }
            rows={1}
            // v1.0.27-pi bug 022 — keep the textarea editable while
            // a turn is in flight so the user can queue a follow-up.
            // The host (useCeoChat / chatWithCharacter) routes the
            // submit with `streamingBehavior: 'followUp'` when the
            // session is busy, so the SDK queues the new message
            // instead of rejecting it. External `disabled` (parent
            // control) still blocks input.
            disabled={disabled}
            // v1.0.33-fix — 语音进行中只读（识别文字实时挂在框里，
            // 允许手敲会把增量重复一遍，见 voiceActive 的说明）。
            readOnly={voiceActive}
            aria-label={labels?.inputAria ?? 'message'}
            className="flex-1 px-3 py-2 bg-transparent border-none outline-none resize-none min-h-[40px] max-h-[200px] text-sm focus:ring-0 disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => {
              // v1.0.27-pi bug 022 — three modes:
              //   showStop    → click calls onStop, button is red
              //   !showStop && hasContent → click calls onSubmit
              //     (host detects the still-busy session and queues)
              //   otherwise    → click is a no-op (button is disabled)
              if (showStop) {
                onStop?.();
              } else if (hasContent) {
                onSubmit();
              }
            }}
            // showStop: always clickable (stop must always work).
            // !showStop && hasContent: also clickable — clicking the
            //   morphed SEND button while a turn is in flight submits
            //   a followUp message, which the host routes with
            //   `streamingBehavior: 'followUp'`.
            // Otherwise (idle + empty): disabled.
            //
            // v1.0.27-pi bug 022 — the previous formula
            // `!showStop && !canSubmit` was wrong: canSubmit already
            // bakes in `!isProcessing`, so an isProcessing + hasContent
            // turn had `canSubmit = false` and the send button was
            // disabled. The user couldn't queue their next thought.
            disabled={!showStop && (!hasContent || voiceActive)}
            title={showStop ? stopLabel : submitLabel}
            aria-label={showStop ? stopLabel : submitLabel}
            className={`w-10 h-10 rounded flex items-center justify-center transition-colors shrink-0 ${
              showStop
                ? 'bg-red-500 text-white hover:bg-red-600'
                : 'bg-claude-accent text-white hover:opacity-90'
            } disabled:opacity-50`}
          >
            {showStop ? (
              <StopIcon className="w-5 h-5" />
            ) : (
              // v1.0.28-pi plan 20 stage 6 — Codex sends with ↑, not →.
              <ArrowUpIcon className="w-5 h-5" />
            )}
          </button>
        </div>

        {/* ponytail: drop-zone hint overlay. Renders only while a file
            is being dragged over the compose area, and lives inside
            the Codex card so the bottom toolbar / attachment row stay
            interactable when the overlay is hidden. */}
        {isDragActive && (
          <div className="flex items-center justify-center gap-2 py-2 text-sm text-claude-accent font-medium pointer-events-none">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="w-5 h-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            释放以上传到当前会话
          </div>
        )}

        {/* Bottom toolbar — slot-driven, host-controlled. */}
        {(leftToolbar || centerToolbar || rightToolbar) && (
          <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-claude-border/40">
            <div className="flex items-center gap-1 shrink-0">{leftToolbar}</div>
            {centerToolbar && (
              <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">{centerToolbar}</div>
            )}
            {!centerToolbar && <div className="flex-1" />}
            <div className="flex items-center gap-2 shrink-0 ml-auto">{rightToolbar}</div>
          </div>
        )}
      </div>

      {mentionVisible && mentionAnchor && (
        <MentionMenu
          root={mentionRoot}
          query={mentionQuery ?? ''}
          anchor={mentionAnchor}
          onPick={handleMentionPick}
          onClose={() => setMentionQuery(null)}
          onPickFiles={onPickFiles}
          onPickFolder={onPickFolder}
        />
      )}

      {slashVisible && slashAnchor && onCommand && (
        <SlashCommandMenu
          inputValue={value}
          anchor={slashAnchor}
          onPick={(cmd: SlashCommand) => {
            setSlashOpen(false);
            // v1.0.27 修 / 命令 bug：
            // 之前 onChange 把 /xxx 删了 + onCommand 只传 cmd.id，导致 arg（如 /model sonnet-4）
            // 完整丢失，runSlashCommand 永远拿不到 arg。
            // 现在：onChange 保留 /xxx，host 自己解析完整 rawText 拿 arg。
            onCommand(cmd, value);
          }}
          onClose={() => setSlashOpen(false)}
        />
      )}
    </div>
  );
};
