/**
 * SpaceTidyAiBar —— 整理面板的 **AI 整理控制区**（plan 166 §4.26 / §4.29）。
 *
 * 从 `SpaceTidyPanel.tsx` 拆出（文件长度硬阈值）。只负责展示与触发：
 * 频率设置（每周/每月/关闭）、**AI 整理 / 深度整理**、本次将使用的模型
 * （demo v2 款 modelbar —— 下拉框可换，默认与当前会话相同）、最近一次运行摘要。
 * 行为由 space-tidy-panel.test.tsx 守。
 *
 * ⭐ v1.0.38（用户 2026-12-08 批注）：两个整理按钮**不再直接开干** ——
 * 点下去是「跳到整理员会话 + 把任务说明预填进输入框」，用户可以改完再发，
 * 跑起来后随时能在会话里点停止。所以这里的 `preparing` 只是「正在准备说明」
 * 的那一瞬间，**不是**「整理在跑」。
 */

import React from 'react';
import {
  formatTime,
  label,
  RUN_STATUS_LABELS,
  TRIGGER_LABELS,
} from '../../services/space/spaceTidyShared';
import type { SpaceAiFrequency, SpaceAiRun, SpaceAiTrigger } from '../../services/space/spaceAiOrganize';

const FREQUENCY_LABELS: Record<SpaceAiFrequency, string> = {
  weekly: '每周',
  monthly: '每月',
  off: '关闭',
};

/** 一次运行的一行摘要（最近一次与历史列表共用同一份格式）。 */
function runLine(r: SpaceAiRun): string {
  return (
    `${formatTime(r.startedAt)} · ${label(TRIGGER_LABELS, r.trigger)} · ${label(RUN_STATUS_LABELS, r.status)}` +
    (r.model ? ` · ${r.model}` : '') +
    ` · 候选 ${r.fileCount} 个` +
    (r.skippedCount > 0 ? `（另有 ${r.skippedCount} 个排队到下次）` : '') +
    ` · 成稿 ${r.finalCount} 个未触碰 · 提案 ${r.proposalCount} 条 · 已保留 ${r.appliedCount} 条 · 消耗 ` +
    (r.tokensUsed === null ? '未回报' : `${r.tokensUsed} token`) +
    (r.error ? ` · ${r.error}` : '')
  );
}

/** 模型下拉框的一个选项（enabled 的 LLM 条目）。 */
export interface TidyModelOption {
  id: string;
  /** 显示名：`provider · model`。 */
  label: string;
}

interface Props {
  frequency: SpaceAiFrequency;
  /** 正在准备任务说明（sidecar 建运行 + 组 prompt）；整理本身不在这里跑。 */
  preparing: boolean;
  /** 可选的 LLM 条目（下拉框选项）；空 = 没配置任何可用模型。 */
  models: TidyModelOption[];
  selectedModelId: string | null;
  onSelectModel: (id: string) => void;
  /** 运行记录（最近在前）；[0] 显示为「上次 AI 整理」，全量进运行历史列表。 */
  runs: SpaceAiRun[];
  onFrequency: (f: SpaceAiFrequency) => void;
  onRun: (trigger: SpaceAiTrigger) => void;
}

const SpaceTidyAiBar: React.FC<Props> = ({
  frequency,
  preparing,
  models,
  selectedModelId,
  onSelectModel,
  runs,
  onFrequency,
  onRun,
}) => {
  const latest = runs[0];
  return (
  <>
    {/* 控制行：自动频率 + 两个整理入口（跳会话，不直接开干） */}
    <div className="flex flex-wrap items-center gap-2 mb-2 text-xs">
      <span className="text-claude-textSecondary">自动整理</span>
      {(['weekly', 'monthly', 'off'] as const).map((f) => (
        <button
          key={f}
          onClick={() => onFrequency(f)}
          title={`自动整理频率设为${FREQUENCY_LABELS[f]}`}
          className={`px-2 py-0.5 rounded border ${
            frequency === f
              ? 'border-claude-accent text-claude-accent'
              : 'border-claude-border text-claude-textSecondary hover:text-claude-text'
          }`}
        >
          {FREQUENCY_LABELS[f]}
        </button>
      ))}
      <div className="flex-1" />
      <button
        onClick={() => onRun('manual')}
        disabled={preparing}
        title="跳到「整理员」会话并把任务说明填进输入框 —— 你可以改完再发，跑起来后随时能停"
        className="px-2 py-0.5 rounded border border-claude-border text-claude-text hover:border-claude-accent disabled:opacity-50"
      >
        {preparing ? '准备中…' : '✨ AI 整理'}
      </button>
      <button
        onClick={() => onRun('deep')}
        disabled={preparing}
        title="同上，但允许整理员深读更多文件正文（更贵；同样先给你改提示词的机会）"
        className="px-2 py-0.5 rounded border border-claude-border text-claude-text hover:border-claude-accent disabled:opacity-50"
      >
        深度整理
      </button>
    </div>

    {/* modelbar：本次用哪个模型，下拉可换（规则层清理不花模型成本） */}
    <div
      className="flex items-center gap-1 rounded bg-claude-surfaceInset px-2 py-1 text-xs text-claude-textSecondary mb-2"
      data-testid="tidy-modelbar"
    >
      <span>🧠 模型</span>
      {models.length === 0 ? (
        <b className="text-claude-text">未配置（到设置里启用一个 LLM）</b>
      ) : (
        <select
          data-testid="tidy-model-select"
          value={selectedModelId ?? ''}
          onChange={(e) => onSelectModel(e.target.value)}
          disabled={preparing}
          title="AI 整理用哪个模型；默认与当前会话相同，可换成已启用的其它 LLM"
          className="px-1 py-0.5 rounded border border-claude-border bg-claude-surface text-claude-text text-xs"
        >
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      )}
      <span className="ml-auto text-[11px]">规则清理零模型成本</span>
    </div>

    {/* 只在开了自动频率时才提示（关着就少一行字） */}
    {frequency !== 'off' && (
      <p className="text-[11px] text-claude-textSecondary mb-2">
        自动整理只在应用开着时触发，错过的周期下次打开后补跑。
      </p>
    )}

    {/* 最近一次 AI 运行 */}
    {latest && (
      <div
        className="rounded border border-claude-border px-2 py-1 text-[11px] text-claude-textSecondary mb-2"
        data-testid="tidy-latest-run"
      >
        上次 AI 整理：{runLine(latest)}
      </div>
    )}

    {/* 运行历史（plan 166 §4.28 S1）：每次运行一条，错误原文如实可见 */}
    {runs.length > 1 && (
      <details className="mb-2" data-testid="tidy-run-history">
        <summary className="text-[11px] text-claude-textSecondary cursor-pointer select-none">
          运行历史（{runs.length} 次）
        </summary>
        <ul className="mt-1 space-y-1">
          {runs.map((r) => (
            <li
              key={r.id}
              data-testid="tidy-run-history-item"
              className="rounded border border-claude-border px-2 py-1 text-[11px] text-claude-textSecondary"
            >
              {runLine(r)}
            </li>
          ))}
        </ul>
      </details>
    )}
  </>
  );
};

export default SpaceTidyAiBar;
