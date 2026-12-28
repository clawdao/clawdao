/**
 * components/chat/ExecSummary.tsx — v1.0.33 / plan 077
 *
 * 「执行摘要卡」—— 一次工具执行过程的**人话**呈现。
 *
 * 为什么不是旧版的 `ExecBlocksPanel`（plan 077 §2）：
 *   旧版把「工具名 + 原始 args JSON」直接摊在步骤行标题上
 *   （`update_plan · {"explanation":"进入 P2：先读 schema/spec/参考实现…`），
 *   输出更是整段灌进正文 ⇒ 用户看不懂，且重启后整屏原始输出（图2）。
 *
 * 这一版的契约：
 *   ① **过程保留**：步骤一条不少，仍然是时间线。
 *   ② **只说人话**：每行 = 「做了什么 · 对谁做的 · 结果如何」
 *      （人话翻译在 `services/chat/summarizeStep.ts`，纯函数、可单测）。
 *   ③ **噪音折叠**：原始命令 / 原始输出收进二级折叠，**可复制**但默认不展开。
 *   ④ **完成即收行**：全部完成后默认折成一行摘要（点开才展开）；
 *      有步骤还在跑时默认展开（用户要看进度）。
 *
 * ⭐ 实时路径与重载路径共用这一个组件 —— 杜绝「执行中好看、重启后变样」
 *    这种二次分叉（那正是 plan 077 的根因 A）。
 *
 * @module components/chat/ExecSummary
 */
import React, { useState } from 'react';
import {
  BoltIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CommandLineIcon,
  DocumentTextIcon,
  FolderOpenIcon,
  LightBulbIcon,
  MagnifyingGlassIcon,
  MapIcon,
  PencilIcon,
  PencilSquareIcon,
  Squares2X2Icon,
  UserGroupIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline';
import type { ExecStep, ExecStepKind } from '../../services/chat/types';
import {
  buildSummaryLine,
  inferBashAction,
  parseToolArgs,
  summarizeGroup,
  summarizePlan,
  summarizeStep,
} from '../../services/chat/summarizeStep';
import type { StepChip } from '@clawdao/clawdao/shared/exec-summary';
import { flattenContentBlocks, formatClock, formatDuration } from './ExecBlock';
import { PlanBlock } from './PlanBlock';
import type { PlanItem as PlanItemType } from '@clawdao/shared-types';

const KIND_LABEL: Record<ExecStepKind, string> = {
  bash: '命令',
  read: '读取',
  list: '列出',
  search: '搜索',
  plan: '计划',
  write: '写入',
  edit: '修改',
  // ⭐ v1.0.33 / fix-44 —— 派工有自己的标签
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

const KIND_COLOR: Record<ExecStepKind, string> = {
  bash: 'rgb(59 130 246)',
  read: 'rgb(16 185 129)',
  list: 'rgb(20 184 166)',
  search: 'rgb(245 158 11)',
  plan: 'rgb(139 92 246)',
  write: 'rgb(244 63 94)',
  edit: 'rgb(249 115 22)',
  // ⭐ v1.0.33 / fix-44 —— 派工用紫色（与「更新计划」的 violet-500 区分开）
  dispatch: 'rgb(168 85 247)',
  other: 'rgb(161 161 170)',
};

const FAILED_COLOR = 'rgb(239 68 68)';

/**
 * 摘要行里每个类别的图标（Codex 式：图标 + 人话短语）。
 *
 * ⭐ 图标按**动作**给，不按工具名 —— 用户扫一眼就知道这轮干了什么。
 */
const CHIP_ICON: Record<StepChip['key'], React.ComponentType<{ className?: string }>> = {
  read: DocumentTextIcon,
  write: PencilIcon,
  edit: PencilSquareIcon,
  list: FolderOpenIcon,
  search: MagnifyingGlassIcon,
  bash: CommandLineIcon,
  plan: MapIcon,
  other: Squares2X2Icon,
  thinking: LightBulbIcon,
  // ⭐ v1.0.33 / fix-44 —— 派工有自己的图标（用户一眼要看出「派给谁了」）
  dispatch: UserGroupIcon,
};

/** 同类步骤合并（连续 read/list/search）—— 与旧版 `groupSteps` 同口径。 */
const EXPLORING_KINDS: ReadonlySet<ExecStepKind> = new Set(['read', 'list', 'search']);

type Group =
  | { kind: 'group'; steps: ExecStep[]; groupKind: ExecStepKind }
  | { kind: 'single'; step: ExecStep };

export function groupSteps(steps: ExecStep[]): Group[] {
  const out: Group[] = [];
  let i = 0;
  while (i < steps.length) {
    const s = steps[i];
    if (!EXPLORING_KINDS.has(s.kind)) {
      out.push({ kind: 'single', step: s });
      i += 1;
      continue;
    }
    let j = i + 1;
    while (j < steps.length && steps[j].kind === s.kind) j += 1;
    out.push({ kind: 'group', steps: steps.slice(i, j), groupKind: s.kind });
    i = j;
  }
  return out;
}

// ── 折叠态的一行摘要 ────────────────────────────────────────────────

const StatusChip: React.FC<{ badge: '全部成功' | '有失败' | '进行中' }> = ({ badge }) => {
  const cls =
    badge === '全部成功'
      ? 'bg-emerald-500/10 text-emerald-700'
      : badge === '有失败'
        ? 'bg-red-500/10 text-red-600'
        : 'bg-claude-accent/10 text-claude-accent';
  const Icon = badge === '全部成功' ? CheckCircleIcon : badge === '有失败' ? XCircleIcon : BoltIcon;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-[1px] text-[11px] ${cls}`}>
      <Icon className="w-3 h-3" />
      {badge}
    </span>
  );
};

// ── 单步详情 ────────────────────────────────────────────────────────

const RAW_PREVIEW_LINES = 40;
const RAW_PREVIEW_CHARS = 2000;

function previewRaw(text: string): { text: string; truncated: boolean } {
  let out = text;
  let truncated = false;
  const lines = out.split('\n');
  if (lines.length > RAW_PREVIEW_LINES) {
    out = lines.slice(0, RAW_PREVIEW_LINES).join('\n');
    truncated = true;
  }
  if (out.length > RAW_PREVIEW_CHARS) {
    out = out.slice(0, RAW_PREVIEW_CHARS);
    truncated = true;
  }
  return { text: out, truncated };
}

const CopyButton: React.FC<{ text: string }> = ({ text }) => {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="text-[10.5px] text-claude-textSecondary hover:text-claude-text shrink-0"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
          () => setCopied(false),
        );
      }}
    >
      {copied ? '已复制' : '复制'}
    </button>
  );
};

/** 「这步做了什么」—— 人话三行：动作 / 对象 / 结果。 */
const StepDetail: React.FC<{ step: ExecStep; summary: ReturnType<typeof summarizeStep> }> = ({
  step,
  summary,
}) => {
  const args = parseToolArgs(step.argsPreview);
  const rawCommand = typeof args?.command === 'string' ? args.command : '';
  const rawOutput = step.output ?? '';
  const readable = flattenContentBlocks(rawOutput) ?? rawOutput;
  const { text: outText, truncated } = previewRaw(readable);
  const plan = step.kind === 'plan' ? summarizePlan(args).plan : undefined;

  return (
    <div className="mt-1.5 rounded-lg border border-claude-border overflow-hidden">
      {plan && plan.length > 0 && (
        <div className="px-2.5 py-2 border-b border-claude-borderLight bg-claude-surfaceInset/40">
          <PlanBlock plan={plan as PlanItemType[]} bare />
        </div>
      )}
      <div className="px-2.5 py-2 space-y-1">
        <div className="text-[11px] text-claude-text">
          <span className="text-claude-textSecondary">动作 · </span>
          {summary.title}
        </div>
        {summary.target && (
          <div className="text-[11px] text-claude-text break-all">
            <span className="text-claude-textSecondary">对象 · </span>
            <span className="font-mono">{summary.target}</span>
          </div>
        )}
        {summary.note && (
          <div className="text-[11px] text-claude-textSecondary break-all">
            <span className="text-claude-textSecondary">结果 · </span>
            {summary.note}
          </div>
        )}
      </div>
      {rawCommand && (
        <details className="border-t border-claude-borderLight">
          <summary className="cursor-pointer select-none list-none px-2.5 py-1.5 text-[11px] text-claude-textSecondary hover:text-claude-text flex items-center gap-1">
            <ChevronRightIcon className="w-3 h-3" />
            原始命令
          </summary>
          <div className="px-2.5 pb-2 font-mono text-[11px] whitespace-pre-wrap break-all text-claude-text">
            {rawCommand}
          </div>
        </details>
      )}
      {rawOutput && (
        <details className="border-t border-claude-borderLight">
          <summary className="cursor-pointer select-none list-none px-2.5 py-1.5 text-[11px] text-claude-textSecondary hover:text-claude-text flex items-center gap-1">
            <ChevronRightIcon className="w-3 h-3" />
            原始输出
            <span className="ml-auto flex items-center gap-2">
              <span className="text-[10.5px] text-claude-textSecondary">
                {readable.split('\n').length} 行
              </span>
              <CopyButton text={readable} />
            </span>
          </summary>
          <pre
            className={`px-2.5 pb-2 font-mono text-[11px] whitespace-pre-wrap break-words ${
              step.status === 'failed' ? 'text-red-600' : 'text-claude-text'
            }`}
          >
            {outText}
            {truncated && <span className="text-claude-textSecondary"> …(已截断)</span>}
          </pre>
        </details>
      )}
    </div>
  );
};

// ── 时间线 ──────────────────────────────────────────────────────────

const StepRow: React.FC<{ step: ExecStep }> = ({ step }) => {
  const [open, setOpen] = useState(false);
  const Icon = KIND_ICON[step.kind];
  const summary = summarizeStep(step);
  const color = step.status === 'failed' ? FAILED_COLOR : KIND_COLOR[step.kind];
  return (
    <li className="relative pl-6 py-1">
      <span
        className="absolute left-[5px] top-0 bottom-0 w-px bg-claude-border"
        aria-hidden="true"
      />
      <span
        className="absolute left-[1px] top-[7px] w-[9px] h-[9px] rounded-full"
        style={{
          background: color,
          boxShadow: '0 0 0 3px var(--claude-bg, #F8F9FB)',
          animation: step.status === 'running' ? 'pulse 1.6s ease-in-out infinite' : undefined,
        }}
        aria-hidden="true"
      />
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid={`exec-summary-row-${step.callId}`}
        className="w-full text-left flex items-baseline gap-2 rounded-md px-1.5 py-1 hover:bg-claude-surfaceInset"
      >
        {open ? (
          <ChevronDownIcon className="w-3 h-3 text-claude-textSecondary shrink-0 translate-y-[2px]" />
        ) : (
          <ChevronRightIcon className="w-3 h-3 text-claude-textSecondary shrink-0 translate-y-[2px]" />
        )}
        <Icon className="w-3.5 h-3.5 text-claude-textSecondary shrink-0 translate-y-[3px]" />
        <span className="text-[12.5px] text-claude-text font-medium shrink-0">
          {summary.title}
        </span>
        {summary.target && (
          <span className="text-[11.5px] text-claude-textSecondary font-mono truncate min-w-0">
            {summary.target}
          </span>
        )}
        <span className="ml-auto shrink-0 text-[10.5px] text-claude-textSecondary font-mono tabular-nums">
          {formatClock(step.startedAt)}
          {' · '}{KIND_LABEL[step.kind]}
          {typeof step.durationMs === 'number' ? ` · ${formatDuration(step.durationMs)}` : ''}
        </span>
      </button>
      {open && <StepDetail step={step} summary={summary} />}
    </li>
  );
};

const ExploringGroupRow: React.FC<{ steps: ExecStep[] }> = ({ steps }) => {
  const [open, setOpen] = useState(false);
  const group = summarizeGroup(steps);
  const Icon = KIND_ICON[group.kind];
  const color = group.status === 'failed' ? FAILED_COLOR : KIND_COLOR[group.kind];
  return (
    <li className="relative pl-6 py-1">
      <span
        className="absolute left-[5px] top-0 bottom-0 w-px bg-claude-border"
        aria-hidden="true"
      />
      <span
        className="absolute left-[1px] top-[7px] w-[9px] h-[9px] rounded-full"
        style={{
          background: color,
          boxShadow: '0 0 0 3px var(--claude-bg, #F8F9FB)',
          animation: group.status === 'running' ? 'pulse 1.6s ease-in-out infinite' : undefined,
        }}
        aria-hidden="true"
      />
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid={`exec-summary-group-${group.kind}`}
        className="w-full text-left flex items-baseline gap-2 rounded-md px-1.5 py-1 hover:bg-claude-surfaceInset"
      >
        {open ? (
          <ChevronDownIcon className="w-3 h-3 text-claude-textSecondary shrink-0 translate-y-[2px]" />
        ) : (
          <ChevronRightIcon className="w-3 h-3 text-claude-textSecondary shrink-0 translate-y-[2px]" />
        )}
        <Icon className="w-3.5 h-3.5 text-claude-textSecondary shrink-0 translate-y-[3px]" />
        <span className="text-[12.5px] text-claude-text font-medium shrink-0">{group.title}</span>
        <span className="text-[11.5px] text-claude-textSecondary font-mono truncate min-w-0">
          {group.items.slice(0, 3).join(' · ')}
          {group.items.length > 3 ? ` … +${group.items.length - 3}` : ''}
        </span>
        <span className="ml-auto shrink-0 text-[10.5px] text-claude-textSecondary font-mono tabular-nums">
          {formatClock(steps[0].startedAt)}
          {' · '}{KIND_LABEL[group.kind]}
        </span>
      </button>
      {open && (
        <ul className="mt-0.5 mb-1">
          {steps.map((s) => (
            <StepRow key={s.id} step={s} />
          ))}
        </ul>
      )}
    </li>
  );
};

// ── 主组件 ──────────────────────────────────────────────────────────

export interface ExecSummaryProps {
  steps: ExecStep[];
  /**
   * 思考块数量（挂在**消息**上，不在步骤里）——
   * Codex 的摘要行里就有「思考 N 次」，那也是过程的一部分。
   */
  thinkingCount?: number;
  /** 强制初始展开态；不给则**默认收成一行**（点开才看时间线）。 */
  defaultExpanded?: boolean;
}

/**
 * 执行摘要卡。
 *
 * ⭐ 默认态规则（plan 077 §3.1）：
 *   • 还有步骤在跑 → **展开**（用户要看进度）
 *   • 全部完成/失败 → **收成一行**（Codex 式：过程保留，但不刷屏）
 *   用户手动展开/折叠后，本卡片内保持用户的选择。
 */
export const ExecSummary: React.FC<ExecSummaryProps> = ({
  steps,
  thinkingCount,
  defaultExpanded,
}) => {
  const running = steps.some((s) => s.status === 'running');
  // ⭐ v1.0.33 / plan 077 W3 —— **默认永远收成一行**。
  //   旧规则是「有步骤在跑 ⇒ 自动展开」⇒ 一个长回合会摊开 84 行
  //   （用户 2026-10-25 实测截图：整屏都是「运行命令 cd /Users/…」）。
  //   ⇒ 现在默认一行（Codex 式），点开才看时间线；
  //   进行中时那一行会**随步骤增长实时变化**（chips 递增）⇒ 仍有进度感。
  const [expanded, setExpanded] = useState<boolean>(() => defaultExpanded ?? false);
  if (steps.length === 0) return null;

  const line = buildSummaryLine(steps, { thinkingCount });
  const groups = groupSteps(steps);
  const totalMs = line.totalMs;

  if (!expanded) {
    return (
      <div className="mt-2" data-testid="exec-summary">
        <button
          type="button"
          onClick={() => setExpanded(true)}
          data-testid="exec-summary-toggle"
          className="w-full flex items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-claude-surfaceInset transition-colors"
        >
          <span className="w-[20px] h-[20px] rounded-md bg-claude-accent/10 text-claude-accent grid place-items-center shrink-0">
            <BoltIcon className="w-3.5 h-3.5" />
          </span>
          {/* ⭐ Codex 式的一行人话细节：图标 + 短语，逗号分隔 */}
          <span className="flex items-center gap-2 flex-wrap min-w-0 text-[12.5px] text-claude-textSecondary">
            {line.chips.map((chip) => {
              const Icon = CHIP_ICON[chip.key] ?? CHIP_ICON.other;
              return (
                <span
                  key={chip.key}
                  data-testid={`exec-summary-chip-${chip.key}`}
                  className="inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Icon className="w-3.5 h-3.5 text-claude-textTertiary" />
                  {chip.label}
                </span>
              );
            })}
          </span>
          <span className="ml-auto flex items-center gap-2 shrink-0">
            {running && (
              <span className="inline-flex items-center gap-1 text-[11px] text-claude-accent">
                <span
                  className="w-1.5 h-1.5 rounded-full bg-claude-accent"
                  style={{ animation: 'pulse 1.6s ease-in-out infinite' }}
                />
                进行中
              </span>
            )}
            {line.badge === '有失败' && <StatusChip badge="有失败" />}
            <span className="text-[10.5px] text-claude-textTertiary font-mono tabular-nums">
              {line.count} 步
              {totalMs > 0 ? ` · ${formatDuration(totalMs)}` : ''}
            </span>
            <ChevronRightIcon className="w-3.5 h-3.5 text-claude-textTertiary" />
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className="mt-2" data-testid="exec-summary">
      <div className="rounded-xl border border-claude-border bg-claude-surface overflow-hidden">
        <button
          type="button"
          onClick={() => setExpanded(false)}
          data-testid="exec-summary-toggle"
          className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-claude-surfaceHover transition-colors"
        >
          <span className="w-[20px] h-[20px] rounded-md bg-claude-accent/10 text-claude-accent grid place-items-center shrink-0">
            <BoltIcon className="w-3.5 h-3.5" />
          </span>
          {/* 展开态沿用同一行人话摘要 ⇒ 折叠/展开只差下面那段时间线 */}
          <span className="flex items-center gap-2 flex-wrap min-w-0 text-[12.5px] text-claude-textSecondary">
            {line.chips.map((chip) => {
              const Icon = CHIP_ICON[chip.key] ?? CHIP_ICON.other;
              return (
                <span key={chip.key} className="inline-flex items-center gap-1 whitespace-nowrap">
                  <Icon className="w-3.5 h-3.5 text-claude-textTertiary" />
                  {chip.label}
                </span>
              );
            })}
          </span>
          <span className="ml-auto flex items-center gap-2 shrink-0">
            {line.badge !== '全部成功' && <StatusChip badge={line.badge} />}
            <span className="text-[10.5px] text-claude-textTertiary font-mono tabular-nums">
              {line.count} 步
              {totalMs > 0 ? ` · ${formatDuration(totalMs)}` : ''}
            </span>
            <ChevronDownIcon className="w-3.5 h-3.5 text-claude-textTertiary" />
          </span>
        </button>
        <ul className="border-t border-claude-borderLight px-2 py-1.5">
          {groups.map((g, i) =>
            g.kind === 'group' ? (
              <ExploringGroupRow key={`grp-${i}`} steps={g.steps} />
            ) : (
              <StepRow key={g.step.id} step={g.step} />
            ),
          )}
        </ul>
      </div>
    </div>
  );
};

export default ExecSummary;
