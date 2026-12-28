/**
 * ChatBubble.legacyExecSteps.test.tsx — v1.0.27 v7.9
 *
 * 覆盖执行历史兜底 bug：v1.0.27 收尾批某次严格按 messageId 过滤 meta.execSteps，
 * 老 session 的 steps（写于 bug 018 强制 messageId 之前）没 messageId 字段
 * → 过滤全部丢失 → 执行摘要卡不渲染 → 用户原话「执行历史被你改没了」。
 *
 * v7.9 加兜底分支：如果 meta.execSteps.length > 0 但 fromMeta.length === 0
 * → 回退到「显示所有 steps」按时间排序。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChatBubble } from './ChatBubble';
import type { ChatMessage, ExecStep, ChatSessionMeta } from '../services/chat/types';

beforeEach(() => {
  // ponytail: react-vertical-timeline-component uses IntersectionObserver
  (globalThis as any).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
    root = null;
    rootMargin = '';
    thresholds = [];
  };
});

const baseStep = (overrides: Partial<ExecStep> = {}): ExecStep => ({
  id: overrides.id ?? 's1',
  callId: overrides.callId ?? 'c1',
  messageId: overrides.messageId, // 老 session 没设这个字段
  kind: overrides.kind ?? 'bash',
  command: overrides.command ?? 'ls -la',
  status: overrides.status ?? 'completed',
  startedAt: overrides.startedAt ?? '2026-07-20T10:00:00Z',
  finishedAt: overrides.finishedAt ?? '2026-07-20T10:00:01Z',
  durationMs: overrides.durationMs ?? 1000,
  output: overrides.output,
  argsPreview: overrides.argsPreview,
});

const baseMsg = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: overrides.id ?? 'msg-1',
  role: overrides.role ?? 'assistant',
  text: overrides.text ?? 'ls -la',
  status: overrides.status ?? 'completed',
  createdAt: overrides.createdAt ?? '2026-07-20T10:00:00Z',
  thinkingBlocks: overrides.thinkingBlocks ?? [],
  toolCalls: overrides.toolCalls ?? [],
  toolResults: overrides.toolResults ?? [],
  attachments: overrides.attachments,
});

describe('ChatBubble — v7.9 老 session execSteps 兜底', () => {
  it('老 session execSteps 没 messageId → 仍渲染执行摘要卡（v7.9 兜底分支）', () => {
    const legacySteps: ExecStep[] = [
      baseStep({ id: 's1', callId: 'c1' }),
      baseStep({ id: 's2', callId: 'c2', command: 'pwd' }),
    ];
    const meta: ChatSessionMeta = {
      compactions: [],
      labels: [],
      branchSummaries: [],
      modelChanges: [],
      thinkingLevelChanges: [],
      execSteps: legacySteps,
    };
    const msg = baseMsg({ id: 'msg-1', role: 'assistant', text: '' });
    render(<ChatBubble msg={msg} meta={meta} />);
    // v1.0.33 / plan 077 W3 —— 新组件「执行摘要卡」的折叠行是**人话细节**
    expect(screen.getByText(/执行 2 条命令/)).toBeTruthy();
  });

  it('新 session execSteps 有 messageId 且匹配 → 正常显示', () => {
    const steps: ExecStep[] = [
      baseStep({ id: 's1', callId: 'c1', messageId: 'msg-1' }),
    ];
    const meta: ChatSessionMeta = {
      compactions: [],
      labels: [],
      branchSummaries: [],
      modelChanges: [],
      thinkingLevelChanges: [],
      execSteps: steps,
    };
    const msg = baseMsg({ id: 'msg-1', role: 'assistant', text: '' });
    render(<ChatBubble msg={msg} meta={meta} />);
    expect(screen.getByText(/执行 1 条命令/)).toBeTruthy();
  });

  it('execSteps 完全为空 + msg.toolCalls 也空 → 不渲染执行摘要卡', () => {
    const meta: ChatSessionMeta = {
      compactions: [],
      labels: [],
      branchSummaries: [],
      modelChanges: [],
      thinkingLevelChanges: [],
      execSteps: [],
    };
    const msg = baseMsg({ id: 'msg-1', role: 'assistant', text: 'Hello' });
    render(<ChatBubble msg={msg} meta={meta} />);
    expect(screen.queryByTestId('exec-summary')).toBeNull();
  });

  it('user 消息不渲染 exec steps（bug 021: only assistant messages）', () => {
    const legacySteps: ExecStep[] = [baseStep({ id: 's1' })];
    const meta: ChatSessionMeta = {
      compactions: [],
      labels: [],
      branchSummaries: [],
      modelChanges: [],
      thinkingLevelChanges: [],
      execSteps: legacySteps,
    };
    const msg = baseMsg({ id: 'msg-1', role: 'user', text: 'Hello' });
    render(<ChatBubble msg={msg} meta={meta} />);
    expect(screen.queryByTestId('exec-summary')).toBeNull();
  });
});
