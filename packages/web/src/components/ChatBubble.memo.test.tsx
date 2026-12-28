/**
 * ChatBubble.memo.test.tsx — v1.0.27-pi perf（会话页 / 老板页卡死修复）
 *
 * MemoChatBubble 的 memo 契约回归：
 *   1. 未变更消息（Immer 结构共享下 props 引用稳定）在父组件重渲染时
 *      跳过 <ChatBubble /> 内部重渲染 —— 否则流式输出的每个 text chunk
 *      都会让全部气泡重新执行 ReactMarkdown，页面直接卡死。
 *   2. content 变化（正在流式的消息）→ 正常重渲染。
 *
 * 用 ReactMarkdown 作为渲染探针（它是 ChatBubble 里最贵的渲染单元，
 * 也是卡死的直接来源）；MemoChatBubble 内部闭包的 ChatBubble 无法被
 * 模块级 mock 替换，所以不 mock ChatBubble 本身。
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('react-markdown', () => ({
  default: vi.fn(({ children }: any) => <div data-testid="md-body">{children}</div>),
}));

import ReactMarkdown from 'react-markdown';
import { MemoChatBubble } from './ChatBubble';

const MarkdownSpy = vi.mocked(ReactMarkdown);

beforeEach(() => {
  MarkdownSpy.mockClear();
});

describe('MemoChatBubble — v1.0.27-pi memo 契约', () => {
  it('props 引用不变时跳过 ChatBubble 重渲染；content 变化时重渲染', () => {
    const props = {
      id: 'm1',
      role: 'agent',
      content: '第一条回复',
      timestamp: '2026-08-25T10:00:00Z',
      status: 'completed',
    };
    const { rerender } = render(<MemoChatBubble {...props} />);
    expect(MarkdownSpy).toHaveBeenCalledTimes(1);

    // 父组件重渲染但该消息 props 引用不变 → memo 跳过，不再解析 Markdown
    rerender(<MemoChatBubble {...props} />);
    expect(MarkdownSpy).toHaveBeenCalledTimes(1);

    // 流式 chunk：只有 content 变化 → 仅该气泡重新解析 Markdown
    rerender(<MemoChatBubble {...props} content="第一条回复（续写）" />);
    expect(MarkdownSpy).toHaveBeenCalledTimes(2);
  });

  it('渲染 markdown 正文（role agent → assistant 归一化）', () => {
    const { getByTestId } = render(
      <MemoChatBubble
        id="m2"
        role="agent"
        content="**加粗** 文本"
        timestamp="2026-08-25T10:00:00Z"
      />,
    );
    expect(getByTestId('md-body').textContent).toContain('**加粗** 文本');
  });
});
