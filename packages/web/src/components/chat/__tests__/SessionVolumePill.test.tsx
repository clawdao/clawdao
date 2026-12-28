/**
 * SessionVolumePill.test.tsx — v1.0.32（2026-09-29 用户反馈第二轮）
 *
 * 钉死这一版的三个契约：
 *   1. 触发条件是**会话正文字符数**（`tokenUsage.bySession[key].chars`），
 *      不是上下文占用百分比 —— 第一版做错过，用户当场指出方向不对。
 *      上下文占 20% 的巨大会话要亮，占 100% 的短会话不能亮。
 *   2. 形态只有一个「新建会话」按钮，长度只用颜色表达。
 *   3. 未达阈值 / 没有出口回调 → 不渲染，不占任何空间。
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

import {
  SessionVolumePill,
  severityForChars,
  formatVolume,
  SESSION_VOLUME_WARN_CHARS,
  SESSION_VOLUME_DANGER_CHARS,
} from '../SessionVolumePill';
import tokenUsageReducer, { setUsage } from '../../../store/slices/tokenUsage.slice';

const KEY = 'clawdao:ceo:ceo-1';

function makeStore(chars: number, key = KEY) {
  const store = configureStore({
    reducer: { tokenUsage: tokenUsageReducer },
  });
  store.dispatch(
    setUsage({ sessionKey: key, tokens: Math.ceil(chars / 4), chars, updatedAt: 'now' }),
  );
  return store;
}

const renderPill = (chars: number, onNewSession = vi.fn(), key = KEY) => {
  const store = makeStore(chars, key);
  const utils = render(
    <Provider store={store}>
      <SessionVolumePill sessionKey={key} onNewSession={onNewSession} />
    </Provider>,
  );
  return { ...utils, onNewSession };
};

describe('severityForChars', () => {
  it('按正文字符数分档', () => {
    expect(severityForChars(0)).toBe('ok');
    expect(severityForChars(SESSION_VOLUME_WARN_CHARS - 1)).toBe('ok');
    expect(severityForChars(SESSION_VOLUME_WARN_CHARS)).toBe('warn');
    expect(severityForChars(SESSION_VOLUME_DANGER_CHARS - 1)).toBe('warn');
    expect(severityForChars(SESSION_VOLUME_DANGER_CHARS)).toBe('danger');
  });
});

describe('formatVolume', () => {
  it('按量级选单位', () => {
    expect(formatVolume(512)).toBe('512 字符');
    expect(formatVolume(400_000)).toBe('400k 字符');
    expect(formatVolume(1_500_000)).toBe('1.5M 字符');
  });
});

describe('SessionVolumePill', () => {
  it('体积够小 → 不渲染', () => {
    const { container } = renderPill(1_000);
    expect(container).toBeEmptyDOMElement();
  });

  it('warn 档：渲染一颗药丸，标题带体积', () => {
    const { container } = renderPill(SESSION_VOLUME_WARN_CHARS);
    expect(container).not.toBeEmptyDOMElement();
    const btn = screen.getByRole('button');
    expect(btn.getAttribute('title')).toContain('400k 字符');
    expect(screen.getByText('新建会话')).toBeTruthy();
    expect(container.firstElementChild?.getAttribute('data-session-volume')).toBe('warn');
  });

  it('danger 档：data 属性翻到 danger（长度只用颜色表达）', () => {
    const { container } = renderPill(SESSION_VOLUME_DANGER_CHARS);
    expect(container.firstElementChild?.getAttribute('data-session-volume')).toBe('danger');
  });

  it('点击触发新建会话', () => {
    const onNewSession = vi.fn();
    renderPill(SESSION_VOLUME_WARN_CHARS, onNewSession);
    fireEvent.click(screen.getByRole('button'));
    expect(onNewSession).toHaveBeenCalledTimes(1);
  });

  it('没有出口回调 → 不渲染（没用的提醒等于噪音）', () => {
    const store = makeStore(SESSION_VOLUME_DANGER_CHARS);
    const { container } = render(
      <Provider store={store}>
        <SessionVolumePill sessionKey={KEY} />
      </Provider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('点下去建新会话后，药丸自然消失（新会话从 0 字起算）', () => {
    const onNewSession = vi.fn();
    const store = makeStore(SESSION_VOLUME_DANGER_CHARS, 's1');
    const { rerender } = render(
      <Provider store={store}>
        <SessionVolumePill sessionKey="s1" onNewSession={onNewSession} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(onNewSession).toHaveBeenCalledTimes(1);

    // 切到新会话 s2（0 字）→ 条件不再成立，不渲染
    store.dispatch(setUsage({ sessionKey: 's2', tokens: 0, chars: 0, updatedAt: 'now' }));
    rerender(
      <Provider store={store}>
        <SessionVolumePill sessionKey="s2" onNewSession={onNewSession} />
      </Provider>,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});
