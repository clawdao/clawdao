/**
 * useConsolidator — Phase 6 refactor (#25).
 *
 * Owns the consolidator / promotion / workspace-refresh state for the Memory
 * tab. Returns a single state object + the three handlers. Caller wires the
 * post-action UX (alerts, busy strings, last-report banner) using the
 * returned fields.
 */

import { useCallback, useState } from 'react';
import {
  runDailyConsolidation,
  getPendingPromotions,
  promotePending,
  refreshWorkspaceMemoryMd,
  type ConsolidationReport,
  type PromotionProposal,
} from '../../../../services/memory/consolidator';
import { resolveLlmCredentials } from '../../../../services/memory/llmCredentials';
import { useAppSelector } from '../../../../store/hooks';
import type { SemanticMemory } from '../../../../services/memory/types';

export interface ConsolidatorState {
  busy: string | null;
  report: ConsolidationReport | null;
  pending: PromotionProposal[];
}

export interface ConsolidatorActions {
  runConsolidate: (afterFinish: () => Promise<void> | void) => Promise<void>;
  promoteAll: (afterFinish: () => Promise<void> | void) => Promise<void>;
  refreshWorkspaces: (allMemories: SemanticMemory[]) => Promise<void>;
}

export function useConsolidator(): ConsolidatorState & ConsolidatorActions {
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<ConsolidationReport | null>(null);
  const [pending, setPending] = useState<PromotionProposal[]>(() => getPendingPromotions());
  const modelState = useAppSelector((s) => s.model);

  const runConsolidate = useCallback(async (afterFinish: () => Promise<void> | void) => {
    setBusy('正在合并记忆...');
    try {
      // Pass the resolved LLM credentials — without them the daily-consolidate
      // script falls back to its hardcoded Anthropic default and the run
      // silently dies in report.errors when that provider isn't configured.
      const r = await runDailyConsolidation(resolveLlmCredentials(modelState) ?? {});
      setReport(r);
      setPending(getPendingPromotions());
      await afterFinish();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[MemoryTab] consolidate failed:', err);
      // 异常路径过去只写 console ⇒ 用户点「合并」看起来毫无反应
      alert(`合并失败：${message}`);
    } finally {
      setBusy(null);
    }
  }, [modelState]);

  const promoteAll = useCallback(async (afterFinish: () => Promise<void> | void) => {
    if (pending.length === 0) return;
    if (!confirm(`将 ${pending.length} 条记忆提升为 KB 文档？`)) return;
    setBusy('正在提升到知识库...');
    try {
      const r = await promotePending();
      alert(`提升完成：成功 ${r.succeeded} / 失败 ${r.failed}`);
      setPending([]);
      await afterFinish();
    } catch (err) {
      console.error('[MemoryTab] promote failed:', err);
    } finally {
      setBusy(null);
    }
  }, [pending.length]);

  const refreshWorkspaces = useCallback(async (allMemories: SemanticMemory[]) => {
    const owners = Array.from(
      new Set(
        allMemories
          .filter((m) => m.scope === 'agent' && m.scopeOwner)
          .map((m) => m.scopeOwner as string),
      ),
    );
    if (owners.length === 0) {
      alert('当前没有 AGENT 范围的记忆，无需刷新');
      return;
    }
    setBusy(`正在刷新 ${owners.length} 个员工的 MEMORY.md...`);
    let ok = 0;
    let fail = 0;
    for (const id of owners) {
      const r = await refreshWorkspaceMemoryMd(id);
      if (r.written) ok++;
      else fail++;
    }
    setBusy(null);
    alert(`MEMORY.md 刷新完成：成功 ${ok} / 失败 ${fail}`);
  }, []);

  return { busy, report, pending, runConsolidate, promoteAll, refreshWorkspaces };
}
