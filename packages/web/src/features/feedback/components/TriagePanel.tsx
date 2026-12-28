/**
 * features/feedback/components/TriagePanel.tsx —— 分诊视图（plan 099 / §22 W-C）
 *
 * 设计稿的「分诊」分段：选一个条目 → 设 priority / type / duplicateOf / questions → 提交。
 *
 * ⭐ 两个口径纪律：
 * 1. **type 下拉只给服务端允许的四个**（crash/bug/feature/docs）—— 服务端 `triage()` 对别的
 *    type 直接 400，客户端多给就是让用户去撞 400；
 * 2. **分诊需要先持有租约**（服务端 `_requireRun`）⇒ 没有租约时提交按钮禁用并说明原因。
 *
 * @module features/feedback/components/TriagePanel
 */
import React, { useEffect, useMemo, useState } from 'react';

import { showAppToast } from '../../../services/toast';
import { triageIssue } from '../agentApi';
import { ISSUE_STATUS_META, ISSUE_TYPE_META, PRIORITY_CLASS, TRIAGE_TYPE_OPTIONS } from '../constants';
import type { FeedbackIssue } from '../types';
import { Alert, KeyValue, SectionTitle, SecondaryButton, Segmented, Tag } from './parts';

export interface TriagePanelProps {
  items: FeedbackIssue[];
  /** 当前设备是否持有租约（分诊的前置条件）。 */
  hasLease: boolean;
  leasedPublicNo?: string | null;
  onDone: () => void;
}

export function TriagePanel({ items, hasLease, leasedPublicNo, onDone }: TriagePanelProps) {
  const [selected, setSelected] = useState<string>('');
  const [priority, setPriority] = useState<string>('2');
  const [type, setType] = useState<string>('feature');
  const [duplicateOf, setDuplicateOf] = useState('');
  const [questions, setQuestions] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!items.length) return;
    if (selected && items.some(item => item.publicNo === selected)) return;
    const preferred = leasedPublicNo && items.some(item => item.publicNo === leasedPublicNo)
      ? leasedPublicNo
      : items[0].publicNo;
    setSelected(preferred);
  }, [items, leasedPublicNo, selected]);

  const current = useMemo(
    () => items.find(item => item.publicNo === selected) || null,
    [items, selected],
  );

  useEffect(() => {
    if (!current) return;
    setPriority(String(current.priority ?? 2));
    setType(current.type);
  }, [current?.publicNo]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    if (!current) return;
    setBusy(true);
    try {
      const payload: Record<string, unknown> = { priority: Number(priority), type };
      if (duplicateOf.trim()) payload.duplicateOf = duplicateOf.trim().toUpperCase();
      if (questions.trim()) payload.questions = [{ question: questions.trim() }];
      const result = await triageIssue(current.publicNo, payload);
      showAppToast(`分诊完成：${current.publicNo} → ${result?.status || '已提交'}`, 'info');
      setDuplicateOf('');
      setQuestions('');
      onDone();
    } catch (error) {
      showAppToast(`分诊失败：${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 space-y-3" data-testid="triage-panel">
      <Alert tone="info" title="分诊视图">
        调 <code>POST /api/v1/agent/issues/:publicNo/triage</code>，可设 priority / labels / type /
        duplicateOf / questions，结果把 issue 推进到 ready / need_info / duplicate。
      </Alert>

      {!hasLease ? (
        <Alert tone="warn" title="分诊需要先持有租约">
          服务端按租约鉴权（与评论 / 进展 / 结案申请同一套）。先在列表里认领一条，再来这里分诊。
        </Alert>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-3">
          <SectionTitle>分诊对象</SectionTitle>
          <select
            value={selected}
            onChange={event => setSelected(event.target.value)}
            data-testid="triage-issue-select"
            className="w-full h-8 px-2 mb-2 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
          >
            {items.map(item => (
              <option key={item.publicNo} value={item.publicNo}>
                {item.publicNo} · {item.title}
              </option>
            ))}
          </select>
          <div className="space-y-1">
            <KeyValue label="当前类型">
              {current ? (
                <Tag tone={(ISSUE_TYPE_META[current.type] || { tone: 'gray' }).tone}>
                  {(ISSUE_TYPE_META[current.type] || { label: current.type }).label}
                </Tag>
              ) : '—'}
            </KeyValue>
            <KeyValue label="当前状态">
              {current ? (
                <Tag tone={(ISSUE_STATUS_META[current.status] || { tone: 'gray' }).tone}>
                  {(ISSUE_STATUS_META[current.status] || { label: current.status }).label}
                </Tag>
              ) : '—'}
            </KeyValue>
            <KeyValue label="当前优先级">
              {current ? <span className={PRIORITY_CLASS[current.priority ?? 2]}>P{current.priority ?? 2}</span> : '—'}
            </KeyValue>
          </div>
        </div>

        <div className="rounded-md border border-claude-border bg-claude-surfaceInset/40 p-3">
          <SectionTitle>分诊动作</SectionTitle>
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <span className="text-[11.5px] text-claude-textTertiary w-[78px]">priority</span>
              <Segmented
                testId="triage-priority"
                value={priority}
                onChange={setPriority}
                options={[
                  { value: '0', label: 'P0' },
                  { value: '1', label: 'P1' },
                  { value: '2', label: 'P2' },
                  { value: '3', label: 'P3' },
                ]}
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11.5px] text-claude-textTertiary w-[78px]">type</span>
              <select
                value={type}
                onChange={event => setType(event.target.value)}
                data-testid="triage-type-select"
                className="h-7 px-2 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
              >
                {TRIAGE_TYPE_OPTIONS.map(option => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11.5px] text-claude-textTertiary w-[78px]">duplicateOf</span>
              <input
                value={duplicateOf}
                onChange={event => setDuplicateOf(event.target.value)}
                placeholder="重复指向的编号，如 CL-1244"
                className="flex-1 h-7 px-2 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
              />
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11.5px] text-claude-textTertiary w-[78px]">questions</span>
              <input
                value={questions}
                onChange={event => setQuestions(event.target.value)}
                placeholder="需要用户补充的信息（可留空）"
                className="flex-1 h-7 px-2 rounded-md border border-claude-border bg-claude-surface text-[12px] outline-none focus:border-claude-accent"
              />
            </div>
          </div>
          <SecondaryButton
            tone="primary"
            disabled={busy || !hasLease || !current}
            onClick={submit}
            testId="triage-submit"
          >
            {busy ? '提交中…' : '提交分诊'}
          </SecondaryButton>
          <div className="mt-2 text-[11px] text-claude-textTertiary leading-relaxed">
            带 questions 提交会把 issue 推进到「待补充」（need_info）；带 duplicateOf 提交则判为「重复」（duplicate）。
            type 下拉**只列服务端允许的四个**（其它类型服务端会直接 400）。
          </div>
        </div>
      </div>
    </div>
  );
}
