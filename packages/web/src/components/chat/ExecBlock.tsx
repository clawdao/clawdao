/**
 * Persisted execution timeline for a chat session, fed from
 * `ChatSession.meta.execSteps` (survives reload). The live `<ToolCard>`
 * in `ChatBubble` handles streaming previews during a turn.
 */

import React, { useState } from 'react';
import {
  VerticalTimeline,
  VerticalTimelineElement,
} from 'react-vertical-timeline-component';
import 'react-vertical-timeline-component/style.min.css';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CommandLineIcon,
  DocumentTextIcon,
  FolderOpenIcon,
  MagnifyingGlassIcon,
  MapIcon,
  PencilSquareIcon,
  Squares2X2Icon,
  UserGroupIcon,
} from '@heroicons/react/24/outline';
import type { ExecStep, ExecStepKind } from '../../services/chat/types';
import type { PlanItem as PlanItemType } from '@clawdao/shared-types';
import { PlanBlock } from './PlanBlock';

const KIND_LABEL: Record<ExecStepKind, string> = {
  bash: '命令',
  read: '读取',
  list: '列出',
  search: '搜索',
  plan: '流程',
  write: '写入',
  edit: '修改',
  // ⭐ v1.0.33 / fix-44 —— 派工有自己的标签（别再混进「工具」）
  dispatch: '派工',
  other: '工具',
};

const KIND_ICON: Record<ExecStepKind, React.ComponentType<{ className?: string }>> = {
  bash: CommandLineIcon,
  read: FolderOpenIcon,
  list: FolderOpenIcon,
  search: MagnifyingGlassIcon,
  plan: MapIcon,
  write: DocumentTextIcon,
  edit: PencilSquareIcon,
  dispatch: UserGroupIcon,
  other: Squares2X2Icon,
};

const OUTPUT_PREVIEW_LINES = 40;
const OUTPUT_PREVIEW_CHARS = 2000;

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  return `${m}m ${rs}s`;
}

// Render an ISO timestamp as 24h HH:MM:SS; fall back to the raw string
// if it can't be parsed.
export function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('en-GB', { hour12: false });
}

// Dot color follows step kind; `failed` overrides to red.
function kindDotColor(kind: ExecStepKind): string {
  switch (kind) {
    case 'bash':   return 'rgb(59 130 246)';   // blue-500
    case 'read':   return 'rgb(16 185 129)';   // emerald-500
    case 'list':   return 'rgb(20 184 166)';   // teal-500
    case 'search': return 'rgb(245 158 11)';   // amber-500
    case 'plan':   return 'rgb(139 92 246)';   // violet-500
    case 'write':  return 'rgb(244 63 94)';    // rose-500
    case 'edit':   return 'rgb(249 115 22)';   // orange-500
    // ⭐ v1.0.33 / fix-44 —— 派工用紫色（与「更新计划」区分开）
    case 'dispatch': return 'rgb(168 85 247)';  // purple-500
    case 'other':  return 'rgb(161 161 170)';  // zinc-400
  }
}

function dotIconStyle(
  kind: ExecStepKind,
  status: ExecStep['status'],
  isCap = false,
): React.CSSProperties {
  const size = 8;
  const offset = (40 - size) / 2; // shrink package's 40×40 container, keep dot center at x=20
  const isRunning = status === 'running';
  const isFailed = status === 'failed';
  const dotColor = isFailed ? 'rgb(239 68 68)' : kindDotColor(kind);
  return {
    width: size,
    height: size,
    marginLeft: offset,
    marginTop: offset,
    borderRadius: '50%',
    background: dotColor,
    // Cap dots get an outer ring so they read as rail endpoints.
    boxShadow: isCap
      ? `0 0 0 4px var(--claude-bg, #F8F9FB), 0 0 0 5px ${dotColor}`
      : 'none',
    animation: isRunning ? 'pulse 2s cubic-bezier(0.4,0,0.6,1) infinite' : 'none',
  };
}

// Strip the package's card chrome so content blends with our surface.
const CONTENT_STYLE_CLEAN: React.CSSProperties = {
  background: 'transparent',
  boxShadow: 'none',
  padding: '0 0 0 0',
  marginLeft: 38,
};

const CONTENT_ARROW_OFF: React.CSSProperties = {
  borderRight: 'none',
  borderLeft: 'none',
};

/** IN (input args, collapsed) / OUT (result, expanded) fold pair. */
function IOFold({ step }: { step: ExecStep }) {
  // v1.0.29.3 — Plan 044 update_plan 工具改用 PlanBlock 渲染（todos 列表），
  // 不用 IN/OUT 折页；tool_result 里 `{ok:true, args:{plan:[...]}}` 不适合普通
  // 文本折叠。复用 PlanBlock + PlanStrip 的 todos 视觉。
  if (step.kind === 'plan') {
    return <UpdatePlanFold step={step} />;
  }
  const args = step.argsPreview?.trim() ?? '';
  const output = step.output ?? '';
  const [inOpen, setInOpen] = React.useState(false);
  const [outOpen, setOutOpen] = React.useState(true);
  return (
    <div className="px-2.5 pb-2 space-y-1.5">
      <details className="rounded bg-claude-surfaceInset/60 border border-claude-border/40" onToggle={(e) => setInOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer text-[10px] uppercase tracking-wide text-claude-textTertiary select-none list-none px-2 py-1 flex items-center gap-1 hover:text-claude-text">
          <ChevronRightIcon className={`w-3 h-3 transition-transform ${inOpen ? 'rotate-90' : ''}`} />
          IN
        </summary>
        <pre className="text-[11px] whitespace-pre-wrap break-words px-2 pb-1.5 pt-0 text-claude-text">
          {args || '（无参数）'}
        </pre>
      </details>
      <details open className="rounded bg-claude-surfaceInset/60 border border-claude-border/40" onToggle={(e) => setOutOpen((e.currentTarget as HTMLDetailsElement).open)}>
        <summary className="cursor-pointer text-[10px] uppercase tracking-wide text-claude-textTertiary select-none list-none px-2 py-1 flex items-center gap-1 hover:text-claude-text">
          <ChevronRightIcon className={`w-3 h-3 transition-transform ${outOpen ? 'rotate-90' : ''}`} />
          OUT
        </summary>
        <div className="px-2 pb-1.5">
          <div className="text-[10px] uppercase tracking-wide text-claude-textTertiary mb-0.5">
            {step.outputKind === 'tree' ? '结构' : step.outputKind === 'flow' ? '流程' : '结果'}
          </div>
          <OutBlock step={step} output={output} />
        </div>
      </details>
    </div>
  );
}

/**
 * v1.0.29.3 — `update_plan` 工具的 IN/OUT 折页换成 PlanBlock 渲染（todos 列表）。
 *
 * step.argsPreview 形如 `{"plan":[{"step":"…","status":"in_progress"},…]}`，
 * step.output 是 sidecar 回执的 JSON 字符串（`{content:[{type:"text",text:"…"}],details:{ok:true}}`）。
 * 解析两边任一即可；优先 argsPreview（更稳定）。
 */
function UpdatePlanFold({ step }: { step: ExecStep }) {
  let plan: Array<{ step: string; status: string }> = [];
  let explanation: string | undefined;
  const tryParse = (raw: string | undefined) => {
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      const arr = Array.isArray(parsed?.plan) ? parsed.plan : [];
      if (arr.length > 0) plan = arr;
      if (typeof parsed?.explanation === 'string') explanation = parsed.explanation;
    } catch { /* not JSON */ }
  };
  tryParse(step.argsPreview);
  tryParse(step.output);
  if (plan.length === 0) {
    return (
      <div className="px-2.5 pb-2 text-[11px] text-claude-textTertiary italic">
        （空计划）
      </div>
    );
  }
  return (
    <div className="px-2 pb-2">
      <PlanBlock explanation={explanation} plan={plan as PlanItemType[]} />
    </div>
  );
}

function OutBlock({ step, output }: { step: ExecStep; output: string }) {
  if (!output && step.status === 'running') {
    return (
      <div className="text-[11px] text-claude-textTertiary italic py-1">运行中…</div>
    );
  }
  if (!output) {
    return (
      <div className="text-[11px] text-claude-textTertiary italic py-1">（无结果）</div>
    );
  }
  // Block-structured payloads (stringified SDK content blocks) render
  // as plain text; anything else keeps its raw form.
  const readable = flattenContentBlocks(output);
  const { text, truncated } = previewOutput(readable ?? output);
  return (
    <pre className={`text-[11px] whitespace-pre-wrap break-words px-2 py-1 rounded ${
      step.status === 'failed'
        ? 'text-red-500 bg-red-500/5'
        : 'text-claude-text bg-claude-surfaceInset'
    }`}>
      {text}
      {truncated && <span className="text-claude-textTertiary"> …(已截断)</span>}
    </pre>
  );
}

/**
 * Tool results arrive stringified as SDK-style content blocks
 * (`{"content":[{"type":"text","text":"…"}, …]}` or a bare block array).
 * Flatten them to readable text by block type so the OUT fold shows the
 * payload, not its JSON wrapper. Returns undefined when the output isn't
 * block-structured (or holds an unknown block shape) — the caller then
 * falls back to showing the raw string.
 */
export function flattenContentBlocks(output: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  const blocks = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { content?: unknown }).content)
      ? (parsed as { content: unknown[] }).content
      : undefined;
  if (!blocks || blocks.length === 0) return undefined;

  const parts: string[] = [];
  for (const block of blocks) {
    const text = blockToText(block);
    if (text === undefined) return undefined; // unknown shape — keep raw
    if (text) parts.push(text);
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

/** One content block → readable text; undefined when the shape is unknown. */
function blockToText(block: unknown): string | undefined {
  if (typeof block === 'string') return block;
  if (!block || typeof block !== 'object' || Array.isArray(block)) return undefined;
  const { type, text, content } = block as { type?: unknown; text?: unknown; content?: unknown };
  if (typeof text === 'string') return text;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const inner of content) {
      const t = blockToText(inner);
      if (t === undefined) return undefined;
      if (t) parts.push(t);
    }
    return parts.length > 0 ? parts.join('\n') : undefined;
  }
  if (type === 'image') {
    const source = (block as { source?: { type?: unknown; url?: unknown } }).source;
    // ponytail: base64 blobs aren't renderable here — show a marker; a
    // url-based source keeps its reference.
    return source && source.type === 'url' && typeof source.url === 'string'
      ? `[图片] ${source.url}`
      : '[图片]';
  }
  return undefined;
}

/** Truncate output for preview by lines then chars. */
function previewOutput(output: string): { text: string; truncated: boolean } {
  if (!output) return { text: '', truncated: false };
  let text = output;
  let truncated = false;
  const lines = text.split('\n');
  if (lines.length > OUTPUT_PREVIEW_LINES) {
    text = lines.slice(0, OUTPUT_PREVIEW_LINES).join('\n');
    truncated = true;
  }
  if (text.length > OUTPUT_PREVIEW_CHARS) {
    text = text.slice(0, OUTPUT_PREVIEW_CHARS);
    truncated = true;
  }
  return { text, truncated };
}

const StepRow: React.FC<{ step: ExecStep; isCap?: boolean }> = ({ step, isCap }) => {
  // ponytail: 默认折叠。用户展开的才展开 —— 6 步默认全开时，IN/OUT 一片密集
  // 噪声（特别有 plan 步骤时更刺眼），用户主动点的才需要看细节。
  const [open, setOpen] = useState(false);
  const Icon = KIND_ICON[step.kind];
  return (
    <VerticalTimelineElement
      iconStyle={dotIconStyle(step.kind, step.status, isCap)}
      iconOnClick={() => setOpen((v) => !v)}
      contentStyle={CONTENT_STYLE_CLEAN}
      contentArrowStyle={CONTENT_ARROW_OFF}
      className={`mb-0 text-[12px] ${
        step.status === 'failed' ? 'bg-red-500/5 border-l-2 border-red-500/40 rounded-r' : ''
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid={`exec-block-row-${step.callId}`}
        className="w-full text-left px-2.5 py-1.5 flex items-center gap-1.5 hover:bg-claude-surfaceInset rounded-md"
      >
        {open ? (
          <ChevronDownIcon className="w-3 h-3 text-claude-textTertiary shrink-0" />
        ) : (
          <ChevronRightIcon className="w-3 h-3 text-claude-textTertiary shrink-0" />
        )}
        <Icon className="w-3.5 h-3.5 text-claude-textSecondary shrink-0" />
        <span className="font-mono text-claude-text">{step.command}</span>
        {step.argsPreview && (
          <span className="text-claude-textTertiary truncate">
            · {step.argsPreview.length > 60 ? step.argsPreview.slice(0, 59) + '…' : step.argsPreview}
          </span>
        )}
        <span className="ml-auto text-[11px] text-claude-textTertiary shrink-0 font-mono tabular-nums">
          {formatClock(step.startedAt)}
          {' · '}{KIND_LABEL[step.kind]}
          {typeof step.durationMs === 'number' ? ` · ${formatDuration(step.durationMs)}` : ''}
        </span>
      </button>
      {open && <IOFold step={step} />}
    </VerticalTimelineElement>
  );
};

const EXPLORING_KINDS: ReadonlySet<ExecStepKind> = new Set(['read', 'list', 'search']);

/** Group consecutive read/list/search steps into one header; other
 *  kinds get one card each. Mirrors Codex `ExecCell::is_exploring_cell`. */
function groupSteps(steps: ExecStep[]): Array<{ kind: 'group'; steps: ExecStep[] } | { kind: 'single'; step: ExecStep }> {
  const out: Array<{ kind: 'group'; steps: ExecStep[] } | { kind: 'single'; step: ExecStep }> = [];
  let i = 0;
  while (i < steps.length) {
    const s = steps[i];
    if (!EXPLORING_KINDS.has(s.kind)) {
      out.push({ kind: 'single', step: s });
      i++;
      continue;
    }
    let j = i + 1;
    while (j < steps.length && steps[j].kind === s.kind) j++;
    out.push({ kind: 'group', steps: steps.slice(i, j) });
    i = j;
  }
  return out;
}

const ExploringGroup: React.FC<{ kind: ExecStepKind; steps: ExecStep[]; isCap?: boolean }> = ({ kind, steps, isCap }) => {
  // ponytail: 同 StepRow，默认折叠。
  const [open, setOpen] = useState(false);
  const Icon = KIND_ICON[kind];
  const aggregateLabel =
    kind === 'read' ? '已读取' : kind === 'list' ? '已列出' : '已搜索';
  const noun =
    kind === 'read' ? '个文件' : kind === 'list' ? '个目录' : '次匹配';
  const status: ExecStep['status'] = steps.every((s) => s.status === 'completed')
    ? 'completed'
    : steps.some((s) => s.status === 'failed')
      ? 'failed'
      : 'running';
  return (
    <>
      {/* Expanded children step up to the outer VerticalTimeline so they
         share one rail (a nested timeline would draw a second rail). */}
      <VerticalTimelineElement
        iconStyle={dotIconStyle(kind, status, isCap)}
        iconOnClick={() => setOpen((v) => !v)}
        contentStyle={CONTENT_STYLE_CLEAN}
        contentArrowStyle={CONTENT_ARROW_OFF}
        className={`mb-0 text-[12px] ${
          status === 'failed' ? 'bg-red-500/5 border-l-2 border-red-500/40 rounded-r' : ''
        }`}
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          data-testid={`exec-block-group-${kind}`}
          className="w-full text-left px-2.5 py-1.5 flex items-center gap-1.5 hover:bg-claude-surfaceInset rounded-md"
        >
          {open ? (
            <ChevronDownIcon className="w-3 h-3 text-claude-textTertiary shrink-0" />
          ) : (
            <ChevronRightIcon className="w-3 h-3 text-claude-textTertiary shrink-0" />
          )}
          <Icon className="w-3.5 h-3.5 text-claude-textSecondary shrink-0" />
          <span className="text-claude-text">{aggregateLabel} {steps.length}{noun}</span>
          <span className="ml-auto text-[11px] text-claude-textTertiary shrink-0 font-mono tabular-nums">
            {formatClock(steps[0].startedAt)}
            {' · '}{KIND_LABEL[kind]}
          </span>
        </button>
      </VerticalTimelineElement>
      {open && steps.map((s) => (
        <StepRow key={s.id} step={s} />
      ))}
    </>
  );
};

export interface ExecBlocksPanelProps {
  steps: ExecStep[];
}

/** Panel shown beneath a ChatBubble when `meta.execSteps` is set.
 *  Always renders (even at 0 steps) so "no meta" and "empty meta" differ. */
export const ExecBlocksPanel: React.FC<ExecBlocksPanelProps> = ({ steps }) => {
  const groups = groupSteps(steps);
  const totalMs = steps.reduce((acc, s) => acc + (s.durationMs ?? 0), 0);
  const [open, setOpen] = React.useState(true);
  return (
    <details
      className="mt-2 text-[11px] text-claude-textSecondary"
      data-testid="exec-blocks-panel"
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className="cursor-pointer select-none hover:text-claude-accent transition-colors list-none inline-flex items-center gap-1">
        <ChevronRightIcon className={`w-3 h-3 transition-transform ${open ? 'rotate-90' : ''}`} />
        执行步骤 ({steps.length})
        {totalMs > 0 && (
          <span className="text-claude-textTertiary ml-1">· 已处理 {formatDuration(totalMs)}</span>
        )}
      </summary>
      {groups.length === 0 ? (
        <div className="px-1 py-1 text-claude-textTertiary italic">
          暂无工具调用 — 当前对话纯文本回复，无 exec step
        </div>
      ) : (
        <div className="exec-timeline">
          <VerticalTimeline
            layout="1-column"
            lineColor="#e4e4e7"
            className="!w-full !max-w-none !mx-0 !mt-1 !px-0 !py-0"
          >
            {groups.map((g, idx) => {
              const isCap = idx === 0 || idx === groups.length - 1;
              return g.kind === 'group'
                ? <ExploringGroup key={`grp-${idx}`} kind={g.steps[0].kind} steps={g.steps} isCap={isCap} />
                : <StepRow key={g.step.id} step={g.step} isCap={isCap} />;
            })}
          </VerticalTimeline>
        </div>
      )}
    </details>
  );
};

export default ExecBlocksPanel;