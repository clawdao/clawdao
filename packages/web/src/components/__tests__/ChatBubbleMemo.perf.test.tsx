/**
 * ChatBubbleMemo.perf.test.tsx — v1.0.32（2026-09-29 用户报告「会话越长输入法越慢」）
 *
 * 这条测试是**根因证据**，不是功能测试。
 *
 * 症状：会话越长，中文/日文输入法逐字输入越卡。看起来像"文件太大"，
 * 但 token 数与渲染成本无关 —— 真正随会话长度线性增长的是**每次按键
 * 重新渲染的气泡数**。
 *
 * 机制：`MemoChatBubble` 用 `React.memo` 包住气泡体（内含整段
 * ReactMarkdown 解析，这是列表里最贵的一步）。`React.memo` 做的是
 * **浅比较**：`footer` 这类 prop 只要换了引用，比较就失败，气泡体
 * 连同 ReactMarkdown 一起重渲染。宿主（ceo-chat.tsx /
 * SessionPanel/index.tsx）过去把 `footer={<MessageActions ... />}`
 * 直接写在 JSX 里 —— 每次渲染都是**全新的元素对象 + 全新闭包**，
 * memo 100% 失效。于是：按一次键 → 宿主 setDraft 重渲染 → 120 个
 * 可见气泡全部重跑 ReactMarkdown → 主线程被占满 → 输入法丢帧。
 *
 * 下面两条 case 钉死这个契约：
 *   - 旧写法（footer 内联）→ 按键后**每条**气泡都重渲染（缺陷）
 *   - 新写法（footer 引用稳定）→ 按键后**零**重渲染（修复）
 */
import React, { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

/** 统计 ReactMarkdown 被解析了几次 —— 它是气泡体里最贵的一步，
 *  也是「memo 失效」最直接的可观测代理。 */
let mdParses = 0;
vi.mock('react-markdown', () => ({
  default: ({ children }: { children?: React.ReactNode }) => {
    mdParses += 1;
    return <div data-testid="md">{children}</div>;
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, d?: string) => d ?? k }),
}));

import { MemoChatBubble } from '../ChatBubble';

const MSG = { role: 'agent', content: '一段比较长的回复内容'.repeat(20) };
const BUBBLE_COUNT = 12;

/** 宿主侧的 footer：复制 / 朗读等操作行。内容对每条消息相同，
 *  只有 messageId 不同 —— 跟真实 MessageActions 的形状一致。 */
const Footer = ({ id }: { id: string }) => (
  <button type="button">操作-{id}</button>
);

/** 旧写法：`footer` 内联在 map 里 —— 每次渲染都是新对象。
 *  复刻 v1.0.29 bug 027 修复时引入的写法。 */
const HostWithInlineFooter: React.FC = () => {
  const [draft, setDraft] = useState('');
  const messages = React.useMemo(
    () => Array.from({ length: BUBBLE_COUNT }, (_, i) => ({ id: `m${i}`, ...MSG })),
    [],
  );
  return (
    <div>
      <input data-testid="draft" value={draft} onChange={(e) => setDraft(e.target.value)} />
      {messages.map((m) => (
        <MemoChatBubble
          key={m.id}
          id={m.id}
          role={m.role}
          content={m.content}
          footer={<Footer id={m.id} />}
        />
      ))}
    </div>
  );
};

/** 新写法：footer 元素引用随消息列表 memo 住，按键时不重建。 */
const HostWithStableFooter: React.FC = () => {
  const [draft, setDraft] = useState('');
  const messages = React.useMemo(
    () => Array.from({ length: BUBBLE_COUNT }, (_, i) => ({ id: `m${i}`, ...MSG })),
    [],
  );
  const footerById = React.useMemo(() => {
    const map = new Map<string, React.ReactNode>();
    for (const m of messages) map.set(m.id, <Footer id={m.id} />);
    return map;
  }, [messages]);
  return (
    <div>
      <input data-testid="draft" value={draft} onChange={(e) => setDraft(e.target.value)} />
      {messages.map((m) => (
        <MemoChatBubble
          key={m.id}
          id={m.id}
          role={m.role}
          content={m.content}
          footer={footerById.get(m.id)}
        />
      ))}
    </div>
  );
};

const typeOneChar = () =>
  fireEvent.change(screen.getByTestId('draft'), { target: { value: '字' } });

describe('MemoChatBubble — 输入法卡顿根因', () => {
  beforeEach(() => {
    mdParses = 0;
  });

  it('旧写法（footer 内联）：一次按键让全部气泡重跑 ReactMarkdown', () => {
    render(<HostWithInlineFooter />);
    const afterMount = mdParses;
    expect(afterMount).toBe(BUBBLE_COUNT);

    typeOneChar();
    expect(mdParses - afterMount).toBe(BUBBLE_COUNT);
  });

  it('新写法（footer 引用稳定）：一次按键零气泡重渲染', () => {
    render(<HostWithStableFooter />);
    const afterMount = mdParses;
    expect(afterMount).toBe(BUBBLE_COUNT);

    typeOneChar();
    expect(mdParses - afterMount).toBe(0);
  });
});
