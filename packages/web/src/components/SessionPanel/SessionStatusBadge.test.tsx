/**
 * SessionStatusBadge.test.tsx — Plan 045 (v1.0.29) §3.2.2
 *
 * 5-state badge coverage. We pass `forceState` to bypass the
 * live chatTaskRegistry / Redux (the badge reads both at mount);
 * the wiring tests are covered by chatTaskRegistry's own suite
 * — here we just lock the render shape.
 *
 * ⚠️ 2026-11-03 —— badge 的两个 `useAppSelector` 现在是**无条件**调用的
 *   （条件 hook ⇒ React #300）。所以：
 *   ① 每个 render 都必须包 `<Provider>`（否则 `useAppSelector` 找不到
 *      react-redux context 直接抛）；
 *   ② 新增「isRunning 翻转 ⇒ hook 数量不变」的回归用例。
 */
import { describe, expect, it, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { SessionStatusBadge } from './SessionStatusBadge';
import { chatTaskRegistry } from '../../services/chat/chatTaskRegistry';

/**
 * 最小 store —— badge 的两个 selector 只读这两个 slice：
 *   · `session.sessions[sessionId].messages`（最后一条 assistant 的 status）
 *   · `agentEvents.lastByTopic[topic]`（thinking 判定）
 */
function makeStore() {
  return configureStore({
    reducer: {
      session: (state = { sessions: {} }) => state,
      agentEvents: (state = { lastByTopic: {} }) => state,
    },
  });
}

function renderBadge(props: React.ComponentProps<typeof SessionStatusBadge>) {
  const store = makeStore();
  const ui = (
    <Provider store={store}>
      <SessionStatusBadge {...props} />
    </Provider>
  );
  const result = render(ui);
  return {
    ...result,
    store,
    rerenderBadge: (next: React.ComponentProps<typeof SessionStatusBadge>) =>
      result.rerender(
        <Provider store={store}>
          <SessionStatusBadge {...next} />
        </Provider>,
      ),
  };
}

afterEach(() => {
  // 注册表是进程级单例 ⇒ 测试之间必须清干净，否则下一个用例会看到残留任务。
  for (const id of ['s-hook']) chatTaskRegistry.finish(id);
});

describe('SessionStatusBadge', () => {
  it('renders nothing for idle state', () => {
    const { container } = renderBadge({ sessionId: 's1', forceState: 'idle' });
    expect(container.firstChild).toBeNull();
  });

  it('renders a blue pulsing dot for running state', () => {
    renderBadge({ sessionId: 's1', forceState: 'running' });
    const dot = screen.getByLabelText('运行中');
    expect(dot).toBeInTheDocument();
    expect(dot.getAttribute('data-session-badge')).toBe('running');
  });

  it('renders a purple 3-dot breathing indicator for thinking state', () => {
    renderBadge({ sessionId: 's1', forceState: 'thinking' });
    const thinking = screen.getByLabelText('思考中');
    expect(thinking).toBeInTheDocument();
    expect(thinking.getAttribute('data-session-badge')).toBe('thinking');
  });

  it('renders a green check for completed state', () => {
    renderBadge({ sessionId: 's1', forceState: 'completed' });
    const check = screen.getByLabelText('已完成');
    expect(check).toBeInTheDocument();
    expect(check.getAttribute('data-session-badge')).toBe('completed');
  });

  it('renders a red X for failed state', () => {
    renderBadge({ sessionId: 's1', forceState: 'failed' });
    const x = screen.getByLabelText('失败');
    expect(x).toBeInTheDocument();
    expect(x.getAttribute('data-session-badge')).toBe('failed');
  });

  it('⚠️ isRunning 从 true 翻到 false 不改变 hook 数量（条件 hook ⇒ React #300）', () => {
    // 2026-11-03 —— 第 2 个 selector 原来写在 `if (isRunning)` 分支里：
    //   · badge 在**任务已注册之后**挂载（isRunning=true）⇒ 首渲染就调了它；
    //   · 任务 finish() ⇒ isRunning=false ⇒ 重渲染**不再**调它
    //     ⇒ hook 数量 4→3 ⇒ React 抛「Rendered fewer hooks than expected」
    //     ⇒ 会话列表整个崩掉。
    //   这条路径每次回合结束都会走到 ⇒ 必须钉死。
    chatTaskRegistry.register({ sessionId: 's-hook', aborter: () => {} });
    const { rerenderBadge } = renderBadge({
      sessionId: 's-hook',
      topic: 'clawdao:employee:ceo',
    });

    expect(() => {
      act(() => {
        chatTaskRegistry.finish('s-hook');
      });
      rerenderBadge({ sessionId: 's-hook', topic: 'clawdao:employee:ceo' });
    }).not.toThrow();
  });

  it('⚠️ topic 有无来回切换不改变 hook 数量（同一个组件实例）', () => {
    const { rerenderBadge } = renderBadge({ sessionId: 's-topic', topic: 'a' });
    expect(() => {
      rerenderBadge({ sessionId: 's-topic', topic: undefined });
      rerenderBadge({ sessionId: 's-topic', topic: 'b' });
    }).not.toThrow();
  });
});
