/**
 * ChatBubble.realData.test.tsx — v1.0.27 v7.9.1 排查
 *
 * 用户截图报告"执行步骤 (N) · 已处理 Xs" 折叠面板不显示。
 * 用真实数据形状（CEO assistant message + toolCalls + meta.execSteps）
 * 跑 ChatBubble 渲染，确认 v7.9.0 之后渲染路径。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ChatBubble } from './ChatBubble';
import type { ChatMessage, ExecStep, ChatSessionMeta, ToolCallEntry, ToolResultEntry } from '../services/chat/types';

beforeEach(() => {
  (globalThis as any).IntersectionObserver = class {
    observe() {} unobserve() {} disconnect() {} takeRecords() { return []; }
    root = null; rootMargin = ''; thresholds = [];
  };
});

describe('ChatBubble — v7.9.1 执行步骤排查', () => {
  it('CEO assistant 消息带 toolCalls + toolResults（无 meta）→ 渲染执行步骤', () => {
    const toolCalls: ToolCallEntry[] = [
      {
        id: 'tc-1',
        name: 'bash',
        argsPreview: 'ls -la',
        startedAt: '2026-08-19T10:00:00Z',
        status: 'completed',
      },
      {
        id: 'tc-2',
        name: 'read',
        argsPreview: '/tmp/x',
        startedAt: '2026-08-19T10:00:01Z',
        status: 'completed',
      },
    ];
    const toolResults: ToolResultEntry[] = [
      { toolCallId: 'tc-1', content: 'file1.txt\nfile2.txt', isError: false, finishedAt: '2026-08-19T10:00:00Z' },
      { toolCallId: 'tc-2', content: 'hello', isError: false, finishedAt: '2026-08-19T10:00:01Z' },
    ];
    const msg: ChatMessage = {
      id: 'msg-1',
      role: 'assistant',
      text: '看下面执行步骤',
      status: 'completed',
      createdAt: '2026-08-19T10:00:00Z',
      thinkingBlocks: [],
      toolCalls,
      toolResults,
    };
    const meta: ChatSessionMeta = {
      compactions: [], labels: [], branchSummaries: [],
      modelChanges: [], thinkingLevelChanges: [],
      execSteps: [],
    };
    render(<ChatBubble msg={msg} meta={meta} />);
    // v1.0.33 / plan 077 W3 —— 新组件「执行摘要卡」：默认收成一行
    // **人话细节**（Codex 式：图标 + 短语）。
    // ⚠️ 1 个 read + 1 个 bash ⇒ 「查看 1 个文件」+「执行 1 条命令」
    expect(screen.getByText(/查看 1 个文件/)).toBeTruthy();
    expect(screen.getByText(/执行 1 条命令/)).toBeTruthy();
  });

  it('CEO assistant 消息 + meta.execSteps 有 messageId 匹配 → 渲染', () => {
    const step: ExecStep = {
      id: 's1', callId: 'c1', messageId: 'msg-1', kind: 'bash',
      command: 'ls -la', status: 'completed',
      startedAt: '2026-08-19T10:00:00Z', finishedAt: '2026-08-19T10:00:01Z',
      durationMs: 1000,
    };
    const meta: ChatSessionMeta = {
      compactions: [], labels: [], branchSummaries: [],
      modelChanges: [], thinkingLevelChanges: [],
      execSteps: [step],
    };
    const msg: ChatMessage = {
      id: 'msg-1', role: 'assistant', text: 'ok', status: 'completed',
      createdAt: '2026-08-19T10:00:00Z', thinkingBlocks: [],
      toolCalls: [], toolResults: [],
    };
    render(<ChatBubble msg={msg} meta={meta} />);
    expect(screen.getByText(/执行 1 条命令/)).toBeTruthy();
  });

  it('老 session data：meta.execSteps 没 messageId → v7.9 兜底分支应渲染', () => {
    // 写于 bug 018 强制 messageId 之前的老 step
    const legacyStep: ExecStep = {
      id: 's1', callId: 'c1', kind: 'bash',
      command: 'ls -la', status: 'completed',
      startedAt: '2026-08-19T10:00:00Z', finishedAt: '2026-08-19T10:00:01Z',
      durationMs: 1000,
      // ❌ 没有 messageId 字段
    };
    const meta: ChatSessionMeta = {
      compactions: [], labels: [], branchSummaries: [],
      modelChanges: [], thinkingLevelChanges: [],
      execSteps: [legacyStep],
    };
    const msg: ChatMessage = {
      id: 'msg-1', role: 'assistant', text: 'ok', status: 'completed',
      createdAt: '2026-08-19T10:00:00Z', thinkingBlocks: [],
      toolCalls: [], toolResults: [],
    };
    render(<ChatBubble msg={msg} meta={meta} />);
    expect(screen.getByText(/执行 1 条命令/)).toBeTruthy();
  });

  it('assistant 消息 + 三个数据源都空 → 不渲染', () => {
    const meta: ChatSessionMeta = {
      compactions: [], labels: [], branchSummaries: [],
      modelChanges: [], thinkingLevelChanges: [],
      execSteps: [],
    };
    const msg: ChatMessage = {
      id: 'msg-1', role: 'assistant', text: '纯文本回复', status: 'completed',
      createdAt: '2026-08-19T10:00:00Z', thinkingBlocks: [],
      toolCalls: [], toolResults: [],
    };
    render(<ChatBubble msg={msg} meta={meta} />);
    expect(screen.queryByTestId('exec-summary')).toBeNull();
  });

  it('plan 040 — concurrent bash + bash with distinct wire-level toolCallIds pair to the right calls (no cross-pair)', () => {
    // plan 040 T9 — pin the wire-level toolCallId pairing in the
    // renderer. The pre-plan-040 reducer used a name + reverse-running
    // heuristic, so two parallel `bash` calls would mis-attribute
    // results when their `tool_result` events arrived in the wrong
    // order. This test guards against regressions in the
    // `stepsFromToolCalls` consumer.
    const toolCalls: ToolCallEntry[] = [
      { id: 'slice-1', toolCallId: 'tc-1', name: 'bash', argsPreview: 'ls /tmp', startedAt: '2026-09-04T08:00:00Z', status: 'completed', finishedAt: '2026-09-04T08:00:00.050Z' },
      { id: 'slice-2', toolCallId: 'tc-2', name: 'bash', argsPreview: 'pwd',     startedAt: '2026-09-04T08:00:00.100Z', status: 'completed', finishedAt: '2026-09-04T08:00:00.150Z' },
    ];
    const toolResults: ToolResultEntry[] = [
      { toolCallId: 'tc-2', content: '/home', finishedAt: '2026-09-04T08:00:00.150Z' },
      { toolCallId: 'tc-1', content: 'file1\nfile2', finishedAt: '2026-09-04T08:00:00.050Z' },
    ];
    const msg: ChatMessage = {
      id: 'msg-1', role: 'assistant', text: '见下面执行步骤',
      status: 'completed', createdAt: '2026-09-04T08:00:00Z',
      thinkingBlocks: [], toolCalls, toolResults,
    };
    const meta: ChatSessionMeta = {
      compactions: [], labels: [], branchSummaries: [],
      modelChanges: [], thinkingLevelChanges: [], execSteps: [],
    };
    render(<ChatBubble msg={msg} meta={meta} />);
    // ponytail: v1.0.33 / plan 077 —— 两层折叠：
    //   ① 全部完成 ⇒ 摘要卡默认收成一行 ⇒ 先点开时间线；
    //   ② 每行默认收起 ⇒ 再点该行才露出「原始输出」。
    // cross-pair 的判据不变（一行的输出不得含另一行的内容）。
    expect(screen.queryByText(/file1/)).toBeNull();
    expect(screen.queryByText(/\/home/)).toBeNull();
    // Use fireEvent (synthetic React event) — programmatic .click()
    // does not trigger React's onClick in jsdom.
    fireEvent.click(screen.getByTestId('exec-summary-toggle'));
    fireEvent.click(screen.getByTestId('exec-summary-row-slice-1'));
    fireEvent.click(screen.getByTestId('exec-summary-row-slice-2'));
    // Step 1 (tc-1) should show "file1\nfile2", NOT "/home"
    expect(screen.getByText(/file1/)).toBeTruthy();
    expect(screen.getByText(/\/home/)).toBeTruthy();
    expect(screen.getByText(/执行 2 条命令/)).toBeTruthy();
  });

  it('plan 040 — back-compat: pre-v1.0.29 result.toolCallId == call.id (slice id) still pairs via the c.id fallback', () => {
    // Pre-plan-040 messages: the slice stored the slice's
    // synthetic `ToolCallEntry.id` in `ToolResultEntry.toolCallId`.
    // The plan-040 consumer in `stepsFromToolCalls` falls back to
    // `resultByLegacyId.get(c.id)` when the call has no wire
    // `toolCallId`. This test guards that back-compat path.
    const toolCalls: ToolCallEntry[] = [
      { id: 'legacy-id-1', name: 'bash', argsPreview: 'ls', startedAt: '2026-08-19T10:00:00Z', status: 'completed', finishedAt: '2026-08-19T10:00:00Z' /* no toolCallId — pre-v1.0.29 */ },
    ];
    const toolResults: ToolResultEntry[] = [
      // toolCallId is the LEGACY slice id (matches ToolCallEntry.id).
      { toolCallId: 'legacy-id-1', content: 'file1', finishedAt: '2026-08-19T10:00:00Z' },
    ];
    const msg: ChatMessage = {
      id: 'msg-1', role: 'assistant', text: 'ok',
      status: 'completed', createdAt: '2026-08-19T10:00:00Z',
      thinkingBlocks: [], toolCalls, toolResults,
    };
    const meta: ChatSessionMeta = {
      compactions: [], labels: [], branchSummaries: [],
      modelChanges: [], thinkingLevelChanges: [], execSteps: [],
    };
    render(<ChatBubble msg={msg} meta={meta} />);
    // ponytail: v1.0.33 / plan 077 —— 先展开摘要卡，再展开该行。
    // Use fireEvent for React synthetic event.
    expect(screen.queryByText(/file1/)).toBeNull();
    fireEvent.click(screen.getByTestId('exec-summary-toggle'));
    fireEvent.click(screen.getByTestId('exec-summary-row-legacy-id-1'));
    expect(screen.getByText(/执行 1 条命令/)).toBeTruthy();
    expect(screen.getByText(/file1/)).toBeTruthy();
  });
});
