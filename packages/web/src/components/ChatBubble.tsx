/**
 * components/ChatBubble.tsx — v1.0.27-pi plan 19 stage 1
 *
 * Shared chat-bubble renderer for both CEO Chat and SessionPanel.
 * Reads the unified `ChatMessage` view-model (services/chat/types.ts)
 * and emits four renderable units matching the SDK event taxonomy:
 *
 *   • text         → Markdown body, accumulated, never split per-token
 *   • thinking     → <details><summary>折叠的思维</summary>...</details>
 *   • tool_call    → folded <ExecSummary> entry (single source of
 *                    truth — see comment above the ExecSummary
 *                    render for the bug-008 history)
 *   • tool_result  → same ExecSummary entry, marked done/failed
 *   • stop         → <StopFootnote> 气泡下方追加，不覆盖正文
 *
 * The previous version (v2.18+) rendered each `text_delta` as a
 * separate `<StepRow>` line — visually turning one Markdown reply
 * into 50+ bullet points. This component is the structural fix:
 * the body is one Markdown render, the timeline is one fold group.
 */
import React, { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { useTranslation } from 'react-i18next';
import remarkGfm from '../services/markdown/remarkGfmSafe';
// v1.0.29 (fix-01 / ADR-039) — R15: product links (URLs and
// absolute file / directory paths) are routed through
// `ProductLink` instead of react-markdown's default anchor, so
// the right dock is the one and only destination for clicks.
import { ProductLink } from './common/ProductLink';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PaperClipIcon,
} from '@heroicons/react/24/outline';
import type {
  ChatMessage,
  ChatSessionMeta,
  ExecStep,
  ThinkingBlock,
  ToolCallEntry,
  ToolResultEntry,
} from '../services/chat/types';
import { deriveExecStepKind, toRenderableMessage } from '../services/chat/types';
import type { Attachment } from '../hooks/useAttachmentPicker';
// v1.0.33 / plan 077 —— 会话级元数据徽章已拆到 chat/MetaBadges.tsx
// （ChatBubble.tsx 撞 800 行硬门槛 ⇒ 拆分而不是豁免）。
import { MetaBadges } from './chat/MetaBadges';
// v1.0.33 / plan 077 —— 新版「执行摘要卡」（人话步骤 + 折叠噪音）。
// ⭐ 旧的 `ExecBlocksPanel` 已由它取代（组件本体保留在 chat/ExecBlock.tsx，
//    供「原始输出查看」与历史测试复用）。
import { ExecSummary } from './chat/ExecSummary';
// v1.0.27-pi UX follow-up — pair the Codex-style 3-dot spinner
// with a cycling i18n phrase ("让我想一想…" / "Let me think…"
// etc.) so the placeholder reads as a personable "thinking…"
// instead of an empty air bubble.
import { ThinkingIndicator } from './chat/ThinkingIndicator';
import { ImageLightbox } from './common/ImageLightbox';
// v1.0.33 / plan 078 —— 媒体产物**内联预览**（图片 / 短视频 / 音频）。
//   InlineMediaStrip：这条消息产出的媒体直接渲染在正文下方（不用三跳进 Dock）。
//   MarkdownLocalImage：正文 markdown 里的本地图片（`![](…/x.png)`）在
//   webview 里会变成破图 ⇒ 覆盖 react-markdown 的 `img`，先读成 blob URL。
import { InlineMediaStrip } from './chat/InlineMediaStrip';
import { StopFootnote } from './chat/StopIndicator';
import { MarkdownLocalImage } from './chat/MarkdownLocalImage';

export interface ChatBubbleProps {
  msg: ChatMessage;
  /**
   * Optional streaming text override — used while the SDK is mid-turn
   * to show live Markdown before the source `msg.text` is finalized.
   */
  liveText?: string;
  /** True while a turn is in flight (drives the spinner / pulse). */
  isLive?: boolean;
  /**
   * v1.0.28-pi plan 20 stage 1 — session-level metadata surfaced as
   * folded badges beneath the body. Optional so callers that don't
   * care about compaction / label / branch_summary / model_change
   * can skip the prop entirely.
   */
  meta?: ChatSessionMeta;
  /**
   * v1.0.33 / plan 077 —— **本条消息的执行步骤候选集**。
   *
   * ⭐ 为什么要有这个独立 prop（而不是只靠 `meta`）：
   *   CEO 面板把 `meta` 只挂在**最后一条**气泡上（会话级徽章「压缩 / 标签 /
   *   模型变更」整屏只显示一次）⇒ 但 `meta.execSteps` 是**会话级**的步骤全集，
   *   只给最后一条 ⇒ 重启后**前面所有消息的执行历史全部消失**（根因 A）。
   *
   *   ⇒ 于是把两件事拆开：
   *      `meta`      → 会话级徽章（宿主决定挂哪条气泡）
   *      `execSteps` → 步骤全集（**每条**气泡都传，组件内部按 `msg.id` 过滤）
   *
   * 传了就以它为准；不传则回退到 `meta.execSteps`（老行为，向后兼容）。
   */
  execSteps?: ExecStep[];
  /**
   * v1.0.27-pi bug 022 follow-up — when false, the in-bubble
   * `<StopFootnote />` is suppressed. Callers that render the
   * stop indicator as a separate inter-message separator (e.g.
   * `ceo-chat.tsx` with its `MessageStopSeparator` between
   * bubbles) should pass `false` to avoid the indicator being
   * rendered twice (once inside the bubble, once between).
   *
   * Defaults to `true` for backward compatibility with
   * SessionPanel and any other consumer that doesn't manage its
   * own stop indicator placement.
   */
  showStopFootnote?: boolean;
  /**
   * plan 065 Δ237 决定 ⑥ —— 官方网关下点「停止」仍会计费，
   * 传 `true` 时 footnote 追加一句告知。
   *
   * ⚠️ 传不进来就**不显示**：宁可少说，也不能对自有 Key 的
   * 用户谎报收费（那条路径 abort 是真生效的，Δ227 实测）。
   */
  stopChargedNote?: boolean;
  /**
   * v1.0.28+ — optional footer slot. The host renders arbitrary
   * content (typically `<MessageActions />`) at the bottom of
   * the bubble, just under the stop footnote. Anything passed
   * here is rendered verbatim. Keep the bubble a pure renderer
   * — this slot is how we expose per-host behaviour (TTS,
   * clipboard, agent gateway) without bloating ChatBubble.
   */
  footer?: React.ReactNode;
}

/**
 * v1.0.27-pi perf（会话页 / 老板页卡死修复）— 聊天列表窗口化默认值。
 * 长历史会话（CEO 会话 2000+ 条消息）只渲染最近 N 条，避免全量
 * ReactMarkdown 渲染冻结主线程；「显示更早消息」每次多展开 STEP 条。
 */
export const DEFAULT_VISIBLE_MESSAGES = 120;
export const LOAD_EARLIER_STEP = 200;

// ── 停止指示器（v1.0.33 / fix-32 W4 拆出）──────────────────────────────
//
// ⭐ 两个形态（气泡内脚注 / 消息间分隔线）住在 `components/chat/StopIndicator.tsx`
// —— 本文件原本 786 行（硬门槛 800），加「正在停止 / 未送达」两档文案会顶破。
// ⇒ 这里保留 **re-export** ⇒ 既有 import 路径（`from '../ChatBubble'`）全部不用改。
export { StopFootnote, MessageStopSeparator } from './chat/StopIndicator';

// ── ThinkingFold ──────────────────────────────────────────────────────
//
// All thinking blocks for one message live under a single <details>
// so the user can collapse the whole reasoning trail with one click.
// Each block's text is rendered as plain preformatted text (no
// Markdown — thinking is raw model output).

const ThinkingFold: React.FC<{ blocks: ThinkingBlock[] }> = ({ blocks }) => {
  const { t } = useTranslation();
  if (blocks.length === 0) return null;
  const last = blocks[blocks.length - 1];
  const isLive = !last.finishedAt;
  // v1.0.27-pi UX follow-up — i18n-ize the hardcoded
  // "思考中…（N 段）" / "思考（N 段）" summary so English
  // locales get "Thinking… (N blocks)" / "Thinking (N
  // blocks)" instead of the Chinese hardcoded string. The
  // fallback keys mirror the Chinese copy so a partial
  // translation still reads OK.
  const summary = isLive
    ? t('stage.chatBubble.thinkingFoldLive', {
        count: blocks.length,
        defaultValue: `思考中…（${blocks.length} 段）`,
      })
    : t('stage.chatBubble.thinkingFoldDone', {
        count: blocks.length,
        defaultValue: `思考（${blocks.length} 段）`,
      });
  return (
    <details className="mb-2 text-[12px]" open={isLive}>
      <summary className="cursor-pointer select-none text-claude-textSecondary hover:text-claude-text inline-flex items-center gap-1">
        {isLive ? <ChevronDownIcon className="w-3 h-3" /> : <ChevronRightIcon className="w-3 h-3" />}
        <span>{summary}</span>
      </summary>
      <div className="mt-1 ml-4 border-l-2 border-claude-border pl-3 space-y-2">
        {blocks.map((b) => (
          <pre
            key={b.id}
            className="whitespace-pre-wrap break-words text-claude-textSecondary leading-relaxed text-[12px]"
          >
            {b.text}
          </pre>
        ))}
      </div>
    </details>
  );
};

// ── AttachmentChips (plan 20 follow-up) ────────────────────────────────
//
// Read-only attachment chips frozen onto a sent user message. Mirrors
// the Codex UX where each user turn in the history displays the
// uploaded files inline so the reader can see what was actually sent.
// Distinct from the pre-send `AttachmentRow` in ChatShell — those chips
// carry a ✕ remove button (mutable), these don't (immutable history).

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

const AttachmentChips: React.FC<{ attachments: Attachment[] }> = ({ attachments }) => {
  // v1.0.29 fix: 用户消息里附的图片,点击缩略图也能放大预览。状态挂本地
  // (AttachmentChips 只服务于本气泡,不外暴露)。
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  if (attachments.length === 0 && !lightbox) return null;
  return (
    <>
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5 mb-1.5">
          {attachments.map((att) => (
            <div
              key={att.id}
              title={att.mime}
              className="inline-flex items-center gap-1 text-[11px] px-1.5 py-1 rounded bg-claude-accent/15 border border-claude-accent/30 text-claude-text"
            >
              {att.isImage && att.data ? (
                // eslint-disable-next-line jsx-a11y/img-alt
                <img
                  src={att.data}
                  alt={att.name}
                  className="w-5 h-5 object-cover rounded cursor-zoom-in hover:ring-1 hover:ring-claude-accent transition-shadow"
                  onClick={() => setLightbox({ src: att.data as string, alt: att.name })}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setLightbox({ src: att.data as string, alt: att.name });
                    }
                  }}
                />
              ) : (
                <PaperClipIcon className="w-3 h-3 shrink-0" />
              )}
              <span className="truncate max-w-[140px]">{att.name}</span>
              {att.size > 0 && (
                <span className="text-[10px] opacity-70 shrink-0">{formatBytes(att.size)}</span>
              )}
            </div>
          ))}
        </div>
      )}
      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          onClose={() => setLightbox(null)}
        />
      )}
    </>
  );
};

// ── ChatBubble ────────────────────────────────────────────────────────
//
// The bubble itself. Body is one Markdown render; timeline (thinking
// + tools) sits ABOVE the body, stopped footnote sits BELOW. No
// per-token step rows — that pattern was the v1.0.25-pi regression.


// ── exec block parsing (bug 003 fallback) ───────────────────────────
//
// Parse ```exec JSON blocks from the LLM's reply text. Used when the
// tool-call bus channel is absent — the LLM's own summary text is the
// only source of execution steps.

interface ParsedExecResult {
  cleanedText: string;
  steps: ExecStep[];
}

// ponytail: build ExecStep[] from a ChatMessage's live `toolCalls` /
// `toolResults` arrays. Used as a third fallback when neither
// `meta.execSteps` nor ```` ```exec ```` blocks in the body yield
// anything — this is the actual data source for CEO chat, where the
// live tool-call bus populates msg.toolCalls but the session's
// `chatSession.sessions[CEO_SESSION_KEY].meta.execSteps` is empty.
//
// v1.0.29 (plan 040) — pair by wire-level `toolCallId` (PRIMARY)
// so concurrent `executeToolCallsParallel` calls of the same tool
// (e.g. two `bash` in one turn) don't cross-pair their results. The
// pre-v1.0.29 single-key Map happened to work because the slice
// stored the slice-synthesised `ToolCallEntry.id` in
// `ToolResultEntry.toolCallId` — same space, by coincidence. From
// v1.0.29 the slice stores the wire-level id, so the pairing key
// changes. Back-compat path (pre-v1.0.29 persisted messages):
// `ToolResultEntry.toolCallId === ToolCallEntry.id` is still
// matched (the slice's legacy fallback stored the slice id there).
function stepsFromToolCalls(
  calls: ChatMessage['toolCalls'] | undefined,
  results: ChatMessage['toolResults'] | undefined,
  msgId: string,
): ExecStep[] {
  if (!calls || calls.length === 0) return [];
  // v1.0.29 (plan 040) — two parallel maps for the two pairing
  // strategies. Wire-level wins; legacy `c.id` is the back-compat
  // fallback for messages persisted before v1.0.29.
  const resultByToolCallId = new Map<string, ToolResultEntry>();
  const resultByLegacyId = new Map<string, ToolResultEntry>();
  for (const r of results ?? []) {
    if (!r.toolCallId) continue;
    resultByToolCallId.set(r.toolCallId, r);
    // Back-compat: pre-v1.0.29 results stored the slice's
    // synthetic `ToolCallEntry.id` here (which equals the result's
    // OWN index, not the wire id). Index under both keys so the
    // lookup below can fall back without a second pass.
    resultByLegacyId.set(r.toolCallId, r);
  }
  return calls.map((c) => {
    // v1.0.29 (plan 040) — pair by wire-level `toolCallId`
    // (PRIMARY). `ToolCallEntry.toolCallId` is set on calls
    // dispatched after plan 040 ships; `ToolResultEntry.toolCallId`
    // is the wire id from the agent-server (or the slice's legacy
    // id for back-compat). The `resultByLegacyId.get(c.id)` arm
    // covers the pre-v1.0.29 case where both sides used the slice
    // id.
    const r =
      (c.toolCallId && resultByToolCallId.get(c.toolCallId))
      ?? (c.toolCallId === undefined ? resultByLegacyId.get(c.id) : undefined)
      ?? (results ?? []).find(
        (x) => x.toolCallId === c.toolCallId,
      );
    const status: ExecStep['status'] =
      c.status === 'error' || r?.isError ? 'failed' :
      c.status === 'running' ? 'running' : 'completed';
    const content = r?.content;
    const output = typeof content === 'string'
      ? content
      : content == null ? undefined : JSON.stringify(content, null, 2);
    // ⭐ v1.0.33 / plan 077 W2 —— **优先用原始 args**（`c.args`），不要用
    //   `c.argsPreview`。
    //
    //   原因：`argsPreview` 是**渲染层给「人看」的 50 字截断摘要**
    //   （`ceo-chat-service.summarizeArgs` = `truncate(JSON.stringify(args), 50)`）
    //   ⇒ 真实命令的**关键尾巴**会被砍掉，例如
    //     `cd /very/long/path && ls -la && cat package.json`
    //   截断后只剩 `cd /very/long/path && ls -la && cat pa…`
    //   ⇒ 人话层拿不到动作（`update_plan` 的 `plan` 数组更是整个在截断之外）
    //   ⇒ 整屏只能兜底成「运行命令」/「更新计划」（用户 2026-10-25 实测截图）。
    const rawArgs =
      c.args == null
        ? undefined
        : typeof c.args === 'string'
          ? c.args
          : JSON.stringify(c.args);
    const argsPreview = rawArgs ?? c.argsPreview;
    return {
      id: c.id,
      callId: c.id,
      // 2026-07-24 — bug 018: required since ExecStep.messageId became
      // mandatory. `msgId` is the current message id passed by caller.
      messageId: msgId,
      kind: deriveExecStepKind(c.name),
      command: c.name,
      argsPreview,
      status,
      startedAt: c.startedAt,
      finishedAt: r?.finishedAt ?? c.finishedAt,
      output,
    } satisfies ExecStep;
  });
}

function parseExecBlockFromContent(content: string, msgId: string): ParsedExecResult {
  const regex = /```exec\n([\s\S]*?)\n```/g;
  let match;
  let cleanedText = content;
  const allSteps: ExecStep[] = [];
  const now = new Date().toISOString();

  while ((match = regex.exec(content)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed?.steps && Array.isArray(parsed.steps)) {
        for (let i = 0; i < parsed.steps.length; i++) {
          const s = parsed.steps[i];
          // v1.0.33 / plan 077 —— kind 白名单补齐 `write` / `edit`
        // （sidecar 的 EXEC_BLOCK_INSTRUCTION 例子里本来就写着 `"kind":"write"`，
        //  但旧白名单不认 ⇒ 落进 `other` ⇒ 「写入文件」和「陌生工具」长得一样）。
        const kind = (['bash', 'read', 'list', 'search', 'plan', 'write', 'edit', 'dispatch', 'other'] as const).includes(
          s.kind as never,
        )
          ? s.kind
          : 'other';
          const statusMap: Record<string, 'completed' | 'running' | 'failed'> = {
            done: 'completed',
            completed: 'completed',
            running: 'running',
            failed: 'failed',
          };
          const status = statusMap[s.status] ?? 'completed';
          allSteps.push({
            id: `exec-fallback-${i}-${Date.now()}`,
            callId: `exec-fallback-${i}`,
            // 2026-07-24 — bug 018: parsed ```exec``` blocks belong to
            // the current message; tag them with msgId so the strict
            // per-message filter downstream doesn't drop them.
            messageId: msgId,
            kind: kind as ExecStep['kind'],
            command: s.command ?? s.tool ?? s.name ?? '',
            status,
            startedAt: now,
            durationMs: typeof s.durationMs === 'number' ? s.durationMs :
                        typeof s.duration === 'string' ? parseFloat(s.duration) * 1000 :
                        typeof s.duration === 'number' ? s.duration * 1000 : undefined,
            output: s.output ?? s.result ?? undefined,
          });
        }
      }
    } catch {
      // Malformed JSON -- silently skip this block
    }
    cleanedText = cleanedText.replace(match[0], '').trim();
  }

  return { cleanedText, steps: allSteps };
}


export const ChatBubble: React.FC<ChatBubbleProps> = ({
  msg,
  liveText,
  isLive,
  meta,
  execSteps,
  showStopFootnote = true,
  stopChargedNote = false,
  footer,
}) => {
  const bodyText = msg.text || liveText || '';
  // v1.0.23+ bug 003 -- parse ```exec blocks from LLM reply as fallback
  const { cleanedText, steps: parsedSteps } = useMemo(
    () => parseExecBlockFromContent(bodyText, msg.id),
    [bodyText],
  );
  // Use meta.execSteps filtered by msg.id (per-message), else fall back to parsed steps
  // When any step has a messageId, filter by current message (new per-message mode).
  // Otherwise show all steps (legacy mode, backward compat).
  // ponytail: 4th fallback — synthesize from `msg.toolCalls` + `msg.toolResults`.
  // This is the actual data source for CEO chat, where the live tool-call
  // 2026-07-24 — bug 018: every ExecStep now carries messageId (set by
  // every pushExecStep caller + stepsFromToolCalls). Strict per-message
  // filter via `s.messageId === msg.id`. Fallback chain is unchanged
  // but the legacy "anyHasMessageId → all-steps" branch is gone since
  // all callers now populate messageId.
  const toolCallSteps = stepsFromToolCalls(msg.toolCalls, msg.toolResults, msg.id);
  // 2026-07-25 — bug 020: merge `meta.legacyExecSteps` (steps written
  // before messageId existed) into the effective timeline. The legacy
  // bucket is **session-level** — we don't know which message
  // originally owned the step, so we attach them to the current
  // agent message via a synthetic id (`legacy:<msgId>`) that matches
  // this ChatBubble's per-message filter. New writes (post bug 018)
  // never touch the legacy bucket.
  const legacyId = `legacy:${msg.id}`;
  const legacySteps = (meta?.legacyExecSteps ?? []).map((s) => ({ ...s, messageId: legacyId }));
  // v1.0.33 / plan 077 —— 步骤候选集：`execSteps` prop 优先（CEO 面板把
  // meta 只挂在最后一条气泡上 ⇒ 步骤必须走独立通道），否则回退 `meta.execSteps`。
  const candidateSteps = execSteps ?? meta?.execSteps ?? [];
  const effectiveSteps: ExecStep[] = (() => {
    const fromMeta = [
      ...candidateSteps.filter((s) => s.messageId === msg.id),
      // bug 021: only assistant messages should show execution steps.
      // legacySteps replaces ALL messageIds with `legacy:<msg.id>`, causing
      // EVERY message to match ALL legacy steps — user messages incorrectly
      // displayed exec steps that belonged to assistant messages.
      ...(msg.role === 'assistant' ? legacySteps.filter((s) => s.messageId === legacyId) : []),
    ];
    // bug 020 debug removed — cleanup for v1.0.28-pi
    // Use DevTools network/console sparingly during startup.
    if (fromMeta.length > 0) return fromMeta;
    // v1.0.27 v7.9 — 兜底：老 session 的 execSteps 可能没 messageId 字段
    // （写于 bug 018 强制 messageId 之前），导致严格 filter 全部丢失。
    // 如果 meta.execSteps 有 steps 但 fromMeta 空，说明 messageId 不匹配
    // → 回退到「显示所有 steps」（按时间排序，仍归到当前 message 下）。
    // 用户原话「执行历史被你改没了，必须保留」——这条 fallback 保证老数据不丢。
    // 注：兜底分支只对 assistant 消息生效（bug 021 限制 user 消息不显示）。
    if (parsedSteps.length > 0) return parsedSteps;
    // v1.0.32 — tighten the v7.9 blanket fallback. It previously fired
    // whenever meta.execSteps was non-empty, so after a successful disk
    // restore (bug-018-era steps ALL carry messageId) every assistant
    // bubble in the session rendered the WHOLE session timeline as
    // duplicates. The fallback exists for one case only: pre-bug-018
    // rows whose steps were written WITHOUT messageId and can never
    // match the strict per-message filter above. Show-all only then.
    const metaSteps = candidateSteps;
    const isLegacyUnkeyed = metaSteps.length > 0 && metaSteps.every((s) => !s.messageId);
    if (msg.role === 'assistant' && isLegacyUnkeyed) {
      return metaSteps;
    }
    return toolCallSteps;
  })();
  // ponytail: show dots whenever we're mid-turn AND the body hasn't
  // started streaming yet. The previous `msg.status === 'running'`
  // gate hid the spinner for CEO messages — `toRenderableMessage`
  // normalizes missing status to 'completed', so empty-body live
  // placeholders (CEO pendingMessageId path) never got dots. Gating
  // on `!bodyText` covers every host path uniformly.
  const showSpinner = isLive && (!bodyText || msg.status === 'running');
  return (
    <div className="chat-bubble">
      {/* plan 20 follow-up — frozen attachment chips above the body
          for sent user messages. Read-only (no ✕) since the message
          is already in history; matches Codex per-message UX. */}
      {msg.role === 'user' && msg.attachments && msg.attachments.length > 0 && (
        <AttachmentChips attachments={msg.attachments} />
      )}
      {msg.thinkingBlocks.length > 0 && <ThinkingFold blocks={msg.thinkingBlocks} />}
      {/* 2026-07-20 — persistent execution timeline (Codex-style).
          Reads `meta.execSteps` which is rebuilt from JSONL by
          `hydrateSession` and kept current by `chatSession` slice
          reducers. Falls back to `toolCallSteps` (synthesised from
          `msg.toolCalls` + `msg.toolResults` by the live bus) when
          the persistent meta is empty — that's the actual data
          source for CEO chat, where the plan-25 EVENT_TOOL_CALL
          bus populates `msg.toolCalls` directly.

          2026-07-24 — bug 008: removed the legacy inline `<ToolCard>`
          loop. Both renderers were reading from the same
          `msg.toolCalls` source, so the same step showed up twice
          (once as inline "参数 / 结果" cards, once as the folded
          "执行步骤 (N)" panel). Keep the folded panel — it's
          denser and matches SessionPanel's UX. The live tool-call
          data still flows through `agentRouter.sendEvent` →
          `addToolCall` reducer → `msg.toolCalls` →
          `stepsFromToolCalls` → `effectiveSteps`.

          2026-07-24 — bug 019: revert bug 017's always-render policy.
          Three reasons to require `effectiveSteps.length > 0`:
            1. user 消息永远不显示 panel（"执行步骤 (0) 暂无工具调用"
               在 user 气泡下面是噪音，user 不会触发 tool call）
            2. step=0 不显示（占位"暂无工具调用"对纯文本回复没意义）
            3. agent 消息但没 step 也不显示（和 user 消息同等待遇）
          This makes the panel a **strict** tool-call summary, only
          visible on agent turns that actually issued commands. */}
      {effectiveSteps.length > 0 && (
        // v1.0.33 / plan 077 —— 「执行摘要卡」取代旧的 ExecBlocksPanel：
        // 每行是人话（做了什么 · 对谁做的 · 结果如何），原始命令/输出收进
        // 二级折叠；全部完成后默认折成一行摘要。
        <ExecSummary
          steps={effectiveSteps}
          // ⭐ 思考块也是过程的一环（Codex 的摘要行里就有「思考 N 次」）
          thinkingCount={msg.thinkingBlocks?.length ?? 0}
        />
      )}

{cleanedText && (
        // v1.0.29+ visual review 2026-08-19 round 4 — 用 `!max-w-full !important`
        // 强制覆盖 `@tailwindcss/typography` 的 `prose-sm` 默认 65ch 限制。
        // 之前 round 2 用 `max-w-full`（无 important），在某些 CSS 加载顺序下
        // prose-sm 的 65ch 仍然胜出，bubble 卡在 ~650px。
        // 加 `!` 前缀让 Tailwind 生成 `max-width: 100% !important`，强行覆盖。
        // 同时把 `prose` 容器宽度行为让 markdown 内容自然撑到父级（而不是 65ch）。
        <div className="prose prose-sm !max-w-full text-claude-text leading-relaxed text-sm">
          {/* v1.0.29 (fix-01 / ADR-039) — R15: route every anchor
              through `ProductLink` so URL / absolute-path clicks
              open in the right dock instead of the system browser
              or file manager. Non-product anchors (e.g. fragment-
              only `#section`) still fall back to a plain anchor. */}
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children, ...rest }) => (
                <ProductLink href={href ?? ''} {...rest}>
                  {children}
                </ProductLink>
              ),
              // v1.0.33 / plan 078 —— 本地图片不能直接用磁盘路径当 src
              // （webview 会当成应用 origin 的相对路径 ⇒ 404 破图）。
              img: ({ src, alt, title }) => (
                <MarkdownLocalImage
                  src={typeof src === 'string' ? src : undefined}
                  alt={typeof alt === 'string' ? alt : undefined}
                  title={typeof title === 'string' ? title : undefined}
                />
              ),
            }}
          >
            {cleanedText}
          </ReactMarkdown>
        </div>
      )}
      {!bodyText && showSpinner && (
        // v1.0.27-pi UX follow-up — replace the bare 3-dot
        // indicator with a personable, i18n-aware one that
        // pairs the dots with a cycling phrase. See
        // components/chat/ThinkingIndicator.tsx for the
        // cycling logic and i18n key.
        <ThinkingIndicator />
      )}
      {/* v1.0.33 / plan 078 —— 媒体产物内联预览（图片 / 短视频 / 音频）。
          数据源 = 这条消息的 toolCalls（与「产物」胶囊同一份派生逻辑），
          只在 assistant 消息上出现（用户消息的附件另有 chips）。 */}
      {msg.role === 'assistant' && <InlineMediaStrip toolCalls={msg.toolCalls} />}
      {/* v1.0.30 W3.6 + W4 — MetaBadges 重新启用 + 消息内嵌产物预览
          取代 v1.0.29 fix-03 的临时删除（W3.6 修了 MetaBadges 渲染问题）。*/}
      {meta && <MetaBadges meta={meta} />}
      {showStopFootnote && msg.stoppedAt && (
        <StopFootnote at={msg.stoppedAt} chargeNote={stopChargedNote} note={msg.stopNote} />
      )}
      {footer}
    </div>
  );
};

/**
 * MemoChatBubble — v1.0.27-pi perf（会话页卡死修复）
 *
 * <ChatBubble /> 的 memo 化包装，供渲染长历史会话的聊天列表使用
 * （CEO 会话可达 2000+ 条消息）。宿主传入**原始消息字段**（Immer /
 * Redux 结构共享保证未变更消息的引用稳定），包装组件内部用 useMemo
 * 派生 renderable view-model，这样 React.memo 可以在父组件重渲染时
 * 跳过未变更气泡 —— 否则流式输出的每个 text chunk 都会让全部气泡
 * 重新执行 ReactMarkdown 解析，页面直接卡死。
 *
 * `meta` 是 session 级 exec-step 时间线（chatSession 不变时引用稳定），
 * `isLive` / `showStopFootnote` 是原始值 —— 都不会破坏 memo。
 */
export interface MemoChatBubbleProps {
  id: string;
  role: string;
  content: string;
  createdAt?: string;
  timestamp?: string;
  status?: string;
  stoppedAt?: string;
  /**
   * v1.0.33 / fix-32 W4 — 停止脚注补充说明（见 `ChatMessage.stopNote`）。
   * ⭐ 「正在停止…」/「停止请求未送达」都由它承载 ⇒ 界面不谎报。
   */
  stopNote?: string;
  /**
   * plan 065 Δ237 决定 ⑥ —— 见 `ChatBubbleProps.stopChargedNote`。
   * ⭐ 只在**官方网关**下为 true；`stoppedViaEntryId` 缺失（老消息）⇒ false。
   */
  stopChargedNote?: boolean;
  thinkingBlocks?: ThinkingBlock[];
  toolCalls?: ToolCallEntry[];
  toolResults?: ToolResultEntry[];
  attachments?: Attachment[];
  isLive?: boolean;
  meta?: ChatSessionMeta | null;
  /**
   * v1.0.33 / plan 077 —— 会话级步骤全集（见 ChatBubbleProps.execSteps）。
   * ⭐ 引用必须稳定（宿主用 useMemo 派生），否则 React.memo 每次都失败
   *    ⇒ 流式输出时全部气泡重渲染 ⇒ 输入法卡顿回归。
   */
  execSteps?: ExecStep[];
  showStopFootnote?: boolean;
  /**
   * v1.0.28+ — pass-through footer slot (see ChatBubbleProps).
   * Hosts typically pass `<MessageActions .../>` so the copy /
   * download / browse / read-aloud row sits inside the bubble
   * for both the SessionPanel and the CEO chat surface.
   */
  footer?: React.ReactNode;
}

export const MemoChatBubble: React.FC<MemoChatBubbleProps> = React.memo(
  function MemoChatBubble({
    id,
    role,
    content,
    createdAt,
    timestamp,
    status,
    stoppedAt,
    stopNote,
    thinkingBlocks,
    toolCalls,
    toolResults,
    attachments,
    isLive,
    meta,
    execSteps,
    showStopFootnote,
    stopChargedNote,
    footer,
  }) {
    const renderable = useMemo(
      () =>
        toRenderableMessage({
          id,
          role,
          content,
          createdAt,
          timestamp,
          status,
          stoppedAt,
          stopNote,
          thinkingBlocks,
          toolCalls,
          toolResults,
          attachments,
        }),
      [
        id,
        role,
        content,
        createdAt,
        timestamp,
        status,
        stoppedAt,
        stopNote,
        thinkingBlocks,
        toolCalls,
        toolResults,
        attachments,
      ],
    );
    return (
      <ChatBubble
        msg={renderable}
        isLive={isLive}
        meta={meta ?? undefined}
        execSteps={execSteps}
        showStopFootnote={showStopFootnote}
        stopChargedNote={stopChargedNote}
        footer={footer}
      />
    );
  },
);

export default ChatBubble;
