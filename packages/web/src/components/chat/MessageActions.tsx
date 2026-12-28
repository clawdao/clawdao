/**
 * components/chat/MessageActions.tsx — v1.0.28+ follow-up
 *
 * Single source of truth for the AI-message footer action row
 * (复制 / 下载 / 浏览 Gateway / 朗读). The row used to live
 * inline inside SessionPanel/index.tsx and was completely
 * missing from the CEO chat surface — every ChatBubble-using
 * host had to re-implement the same four buttons (or skip them
 * entirely). Extracting the row here lets us:
 *   1. ship a consistent UX across CEO chat and SessionPanel
 *   2. keep TTS / clipboard / download wiring at the call site
 *      (so this component stays a pure renderer — no useTTS,
 *      no Redux reads, no React hook coupling).
 *
 * Hosts pass:
 *   - the message text + agent metadata (for the download filename)
 *   - the TTS state + speak/stop callbacks (or `null` to hide the
 *     read-aloud button)
 *   - a `copied` boolean + onCopy callback for the 2-second ✓ state
 *
 * Render guards:
 *   - `hidden` suppresses the entire row (used during mid-stream
 *     placeholders)
 *   - the 下载/浏览/朗读 buttons are suppressed while the content
 *     matches `session.thinking` or starts with `❌` — matches the
 *     previous SessionPanel UX so behavior is byte-identical
 */
import React from 'react';
import { useTranslation } from 'react-i18next';

export interface MessageActionsInstance {
  id: string;
  agentType?: string;
  port?: number;
}

export interface MessageActionsTtsState {
  isSpeaking: boolean;
  currentText: string | null;
  /**
   * v1.0.28+ bug 028 — when provided, this is the primary signal
   * for "is this row the one currently being spoken?". Without
   * it, MessageActions falls back to `currentText === text`, which
   * collapses to a false positive whenever two messages share the
   * same body (e.g. agent replies "你好 👋" twice in a row — every
   * duplicate row would show the "停止" state).
   *
   * Hook providers should always set this whenever they have a
   * stable id; the text fallback is only there so legacy callers
   * that pass `currentText` only keep working.
   */
  currentMessageId?: string | null;
}

export interface MessageActionsProps {
  messageId: string;
  text: string;
  /** Agent display name — used in the download filename
   *  (e.g. "Alex-response-2026-09-01T18-30-00.txt"). */
  agentName?: string;
  /** Agent runtime id — used to look up the Gateway port for the
   *  "浏览" button. Optional; if absent, the browse button is hidden. */
  agentId?: string;
  /** Agent runtime instances (for "浏览 Gateway"). */
  instances?: MessageActionsInstance[];
  /** TTS state — `null` hides the read-aloud button. */
  tts?: MessageActionsTtsState | null;
  /**
   * v1.0.28+ bug 028 — `onSpeak` now receives the row's
   * `messageId` so the underlying TTS provider can publish it
   * into `currentMessageId` and let the row identify itself
   * unambiguously. Callers should pass `messageId` as the second
   * arg.
   */
  onSpeak?: (text: string, messageId: string) => void;
  onStopSpeak?: () => void;
  copied: boolean;
  onCopy: (messageId: string, text: string) => void;
  /** Hide the entire row (e.g. during mid-stream placeholders). */
  hidden?: boolean;
}

// v1.0.32（2026-09-29）— React.memo 包装。这是一行纯展示的操作条，
// 挂在每条气泡的 footer 槽里；宿主一旦因为别的原因让 footer 元素重建，
// 气泡体会重渲染（那是 `MemoChatBubble` 要守的事），但这里至少保证
// 按钮子树本身不会跟着白跑一遍。
//
// 注意：这**不能**替代宿主侧的 `footerByMessageId` memo —— 气泡体里
// 最贵的是 ReactMarkdown，跟本组件无关。回归证据见
// `components/__tests__/ChatBubbleMemo.perf.test.tsx`。
const MessageActionsImpl: React.FC<MessageActionsProps> = ({
  messageId,
  text,
  agentName,
  agentId,
  instances,
  tts,
  onSpeak,
  onStopSpeak,
  copied,
  onCopy,
  hidden,
}) => {
  const { t } = useTranslation();
  if (hidden) return null;

  // Skip the "下载/浏览/朗读" actions while content is the live
  // thinking placeholder or an error marker. Mirrors the previous
  // SessionPanel guard so the UX is identical.
  const isPlaceholder =
    text.includes(t('session.thinking')) || text.includes('❌');

  // v1.0.28+ bug 028 — identify the playing row by messageId first
  // so that duplicate messages don't all light up in lockstep.
  // Fall back to text comparison only when the host hasn't
  // supplied a currentMessageId (legacy TTS provider).
  const isPlayingThis =
    tts != null &&
    tts.isSpeaking &&
    (tts.currentMessageId != null
      ? tts.currentMessageId === messageId
      : tts.currentText === text);

  const instance = agentId
    ? instances?.find((i) => i.agentType === agentId || i.id === agentId)
    : undefined;
  const port = instance?.port;

  const handleSpeakClick = () => {
    if (!tts) return;
    if (isPlayingThis) onStopSpeak?.();
    else onSpeak?.(text, messageId);
  };

  return (
    <div
      className="mt-2 pt-2 border-t border-claude-border flex items-center gap-3 text-[11px]"
      // 2026-09-01 — bug 027: data-testid for ChatBubble footer
      // actions so e2e selectors can target the row by purpose
      // instead of CSS class.
      data-testid="message-actions"
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onCopy(messageId, text);
        }}
        className={`transition-colors flex items-center gap-0.5 ${
          copied
            ? 'text-green-500'
            : 'text-claude-textSecondary hover:text-claude-accent'
        }`}
        title={copied ? t('session.copied') : t('session.copy')}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          className="w-3.5 h-3.5"
        >
          <path
            fillRule="evenodd"
            d="M13.887 3.13c-.63-.388-1.413.062-1.413.803v1.313a.75.75 0 01-.75.75h-4.5a.75.75 0 01-.75-.75V3.933c0-.741-.783-1.191-1.413-.803A5.002 5.002 0 006 11.28V15a3 3 0 003 3h2a3 3 0 003-3v-3.72a5.002 5.002 0 00-.113-8.15zM10.5 3.75a.75.75 0 01.75-.75h1.5a.75.75 0 010 1.5h-1.5a.75.75 0 01-.75-.75zM9 6.75A.75.75 0 019.75 6h.5a.75.75 0 010 1.5h-.5A.75.75 0 019 6.75zM9.75 9a.75.75 0 000 1.5h.5a.75.75 0 000-1.5h-.5z"
            clipRule="evenodd"
          />
        </svg>
        {copied ? t('session.copied') : t('session.copy')}
      </button>
      {!isPlaceholder && (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              const blob = new Blob([text], { type: 'text/plain' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `${agentName || 'agent'}-response-${new Date()
                .toISOString()
                .slice(0, 19)
                .replace(/:/g, '-')}.txt`;
              a.click();
              URL.revokeObjectURL(url);
            }}
            className="text-claude-textSecondary hover:text-claude-accent transition-colors flex items-center gap-0.5"
            title={t('session.download')}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="w-3.5 h-3.5"
            >
              <path
                fillRule="evenodd"
                d="M4.5 2A2.5 2.5 0 002 4.5v11A2.5 2.5 0 004.5 18h11a2.5 2.5 0 002.5-2.5v-11A2.5 2.5 0 0015.5 2h-11zm1 2.5a1 1 0 011-1h1a1 1 0 011 1v1a1 1 0 01-1 1h-1a1 1 0 01-1-1v-1zM2 10a8 8 0 1116 0 8 8 0 01-16 0zm9 3.25a.75.75 0 00-1.5 0V14a.75.75 0 001.5 0v-.75zM9 7a1 1 0 11-2 0 1 1 0 012 0z"
                clipRule="evenodd"
              />
            </svg>
            {t('session.download')}
          </button>
          {port != null && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                window.open(`http://127.0.0.1:${port}`, '_blank');
              }}
              className="text-claude-textSecondary hover:text-claude-accent transition-colors flex items-center gap-0.5"
              title={t('session.browseInGateway')}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 20 20"
                fill="currentColor"
                className="w-3.5 h-3.5"
              >
                <path
                  fillRule="evenodd"
                  d="M4.25 5.5a.75.75 0 00-.75.75v8.5c0 .414.336.75.75.75h8.5a.75.75 0 00.75-.75v-4a.75.75 0 011.5 0v4A2.25 2.25 0 0112.75 17h-8.5A2.25 2.25 0 002 14.75v-8.5A2.25 2.25 0 014.25 4h5a.75.75 0 010 1.5h-5z"
                  clipRule="evenodd"
                />
                <path
                  fillRule="evenodd"
                  d="M6.194 12.753a.75.75 0 001.06.053L16.5 4.44v2.81a.75.75 0 001.5 0v-4.5a.75.75 0 00-.75-.75h-4.5a.75.75 0 000 1.5h2.553l-9.056 8.526a.75.75 0 00-.053 1.06z"
                  clipRule="evenodd"
                />
              </svg>
              浏览
            </button>
          )}
        </>
      )}
      {tts && onSpeak && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleSpeakClick();
          }}
          className={`transition-colors flex items-center gap-0.5 ml-auto ${
            isPlayingThis
              ? 'text-red-400 hover:text-red-300'
              : 'text-claude-textSecondary hover:text-claude-accent'
          }`}
          title={isPlayingThis ? t('session.stopPlayback') : t('session.playVoice')}
        >
          {isPlayingThis ? (
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="w-3.5 h-3.5"
            >
              <path
                fillRule="evenodd"
                d="M2 10a8 8 0 1116 0 8 8 0 01-16 0zm5-2.25A.75.75 0 006.75 7.5h-1.5a.75.75 0 00-.75.75v3.5c0 .414.336.75.75.75h1.5a.75.75 0 00.75-.75v-3.5zm4 0A.75.75 0 0010.75 7.5h-1.5a.75.75 0 00-.75.75v3.5c0 .414.336.75.75.75h1.5a.75.75 0 00.75-.75v-3.5z"
                clipRule="evenodd"
              />
            </svg>
          ) : (
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="w-3.5 h-3.5"
            >
              <path d="M10.5 3.75a.75.75 0 00-1.264-.543l-3.75 3.375H3.75A2.25 2.25 0 001.5 9.75v.375a2.25 2.25 0 002.25 2.25h1.736l3.75 3.375A.75.75 0 0010.5 15.75V3.75z" />
              <path d="M13.78 6.22a.75.75 0 10-1.06 1.06 2.5 2.5 0 010 3.536.75.75 0 001.06 1.06 4 4 0 000-5.656z" />
              <path d="M16.31 3.69a.75.75 0 00-1.06 1.06 6.5 6.5 0 010 9.192.75.75 0 001.06 1.06 8 8 0 000-11.312z" />
            </svg>
          )}
          {isPlayingThis ? t('session.stop') : t('session.readAloud')}
        </button>
      )}
    </div>
  );
};

export const MessageActions = React.memo(MessageActionsImpl);
