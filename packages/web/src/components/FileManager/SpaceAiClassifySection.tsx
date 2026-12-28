/**
 * SpaceAiClassifySection —— **L2 轻量分类**面板段（plan 166 W2-3 / D12）。
 *
 * ## 它是什么
 *
 * D12 四层闸门里「最便宜的那一档」的 UI：开关（默认关）+ 覆盖率 + 「立即分类」。
 *
 * ## 必须如实显示的四件事
 *
 * 1. **默认关**：L2 要调模型，用户没开就不跑（cron 也只看服务端开关）。
 * 2. **覆盖率与待分类数**：分类过的 / 索引总数 / 还有多少候选；
 *    候选被**如实排除**的项也要写出来（成稿 / 空文件 / 临时产物 / 标了无用 / 无哈希）——
 *    否则用户会以为「为什么我的文件一直没被分类」。
 * 3. **token 消耗**：`tokensUsed === null` ⇒ 显示「未回报」，**不许显示 0**。
 * 4. **排队**：`skippedCount > 0` ⇒ 明说「还有 N 个文件排队到下次」。
 */

import React, { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';

import type { RootState } from '../../store';
import { resolveLlmCredentials } from '../../services/memory/llmCredentials';
import {
  fetchClassifyStatus,
  runSpaceAiClassify,
  setL2Enabled,
  type SpaceAiClassifyRun,
  type SpaceAiClassifyStatus,
} from '../../services/space/spaceAiClassify';

const RUN_STATUS_LABELS: Record<string, string> = {
  running: '进行中',
  done: '完成',
  failed: '失败',
  skipped: '已跳过',
};

const TRIGGER_LABELS: Record<string, string> = {
  manual: '手动',
  auto: '自动',
};

/** 「没发起分类」的原因码 → 人话（服务端 + 本模块）。 */
const REASON_LABELS: Record<string, string> = {
  disabled: '自动分类已关闭',
  'no-candidates': '没有需要分类的文件',
  'already-running': '已有一次分类正在进行',
  'no-llm-credentials': '没有可用的 LLM（请先在模型设置里启用一个）',
  'begin-failed': '无法开始分类',
};

const label = (map: Record<string, string>, raw: string): string => map[raw] ?? raw;

function formatTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function describeExcluded(s: SpaceAiClassifyStatus): string {
  const parts: string[] = [];
  if (s.excluded.final > 0) parts.push(`成稿 ${s.excluded.final}`);
  if (s.excluded.empty > 0) parts.push(`空文件 ${s.excluded.empty}`);
  if (s.excluded.tempArtifact > 0) parts.push(`临时产物 ${s.excluded.tempArtifact}`);
  if (s.excluded.ratedUseless > 0) parts.push(`标了无用 ${s.excluded.ratedUseless}`);
  if (s.excluded.unhashable > 0) parts.push(`无内容哈希 ${s.excluded.unhashable}`);
  return parts.join(' · ');
}

function describeRun(r: SpaceAiClassifyRun): string {
  return (
    `${formatTime(r.startedAt)} · ${label(TRIGGER_LABELS, r.trigger)} · ` +
    `${label(RUN_STATUS_LABELS, r.status)}` +
    (r.model ? ` · ${r.model}` : '') +
    ` · 候选 ${r.fileCount} 个` +
    (r.skippedCount > 0 ? `（另有 ${r.skippedCount} 个排队到下次）` : '') +
    ` · 入库 ${r.savedCount} 条` +
    (r.droppedCount > 0 ? ` · 校验丢弃 ${r.droppedCount}` : '') +
    ` · 消耗 ${r.tokensUsed === null ? '未回报' : `${r.tokensUsed} token`}` +
    (r.error ? ` · ${r.error}` : '')
  );
}

const SpaceAiClassifySection: React.FC = () => {
  const model = useSelector((s: RootState) => s.model);
  const [status, setStatus] = useState<SpaceAiClassifyStatus | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setStatus(await fetchClassifyStatus());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const handleToggle = async (next: boolean) => {
    setError(null);
    try {
      await setL2Enabled(next);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRun = async () => {
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      const out = await runSpaceAiClassify({
        trigger: 'manual',
        resolveLlm: () => resolveLlmCredentials(model),
      });
      if (!out.ran) {
        setNotice(
          `没有发起分类：${label(REASON_LABELS, out.reason ?? '')}` +
            (out.error ? `（${out.error}）` : ''),
        );
      } else if (out.status === 'failed') {
        setError(out.error ?? '分类失败');
      } else {
        const dropped = out.dropped?.length ?? 0;
        setNotice(
          `本次入库 ${out.saved ?? 0} 条分类` +
            (dropped > 0 ? `，另有 ${dropped} 条被校验丢弃` : '') +
            (out.tokensUsed === null || out.tokensUsed === undefined
              ? '；token 消耗上游未回报'
              : `；消耗 ${out.tokensUsed} token`),
        );
      }
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const enabled = status?.enabled === true;

  return (
    <div className="mt-2 border-t border-claude-border pt-2" data-testid="space-ai-classify">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-claude-text">轻量分类（L2）</span>
        <span className="text-claude-textSecondary">
          给每个文件判类别 + 写一句话摘要，结果缓存；L4 整理会优先用它。
        </span>
        <div className="flex-1" />
        <button
          onClick={() => void handleToggle(!enabled)}
          title={enabled ? '关闭自动分类' : '开启自动分类（会调用模型）'}
          className={`px-2 py-0.5 rounded border ${
            enabled
              ? 'border-claude-accent text-claude-accent'
              : 'border-claude-border text-claude-textSecondary hover:text-claude-text'
          }`}
        >
          {enabled ? '已开启' : '已关闭'}
        </button>
        <button
          onClick={() => void handleRun()}
          disabled={running}
          title="按当前候选跑一次分类（会调用模型）"
          className="px-2 py-0.5 rounded border border-claude-border text-claude-text hover:border-claude-accent disabled:opacity-50"
        >
          {running ? '分类中…' : '立即分类'}
        </button>
      </div>

      <div className="mt-1 text-[11px] text-claude-textSecondary">
        ⚠️ 默认关闭；开启后每个整点（:41）会检查一次，只在有候选时才调用模型。
      </div>

      {status && (
        <div className="mt-1 text-[11px] text-claude-textSecondary">
          已分类 {status.classified} / {status.total} 个文件 · 待分类 {status.pending} 个
          {describeExcluded(status) ? ` · 不进候选：${describeExcluded(status)}` : ''}
        </div>
      )}
      {status?.lastRun && (
        <div className="mt-1 text-[11px] text-claude-textSecondary">
          最近一次：{describeRun(status.lastRun)}
        </div>
      )}

      {error && <div className="mt-1 text-red-500">出错了：{error}</div>}
      {notice && <div className="mt-1 text-claude-textSecondary">{notice}</div>}
    </div>
  );
};

export default SpaceAiClassifySection;
