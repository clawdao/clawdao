/**
 * `__tests__/LocalContextWindowHint.test.tsx` —— v1.0.39 / plan 171 D1③ + D4：
 * **本地模型窗口来源标注**的守卫。
 *
 * ## 覆盖（plan 171 §5）
 *
 * | # | 断言 | 为什么重要 |
 * |---|---|---|
 * | ① | 「用户声明」态渲染声明值 | R1：来源必须可见 |
 * | ② | 「保守兜底」态渲染保守值 **+ 明确说明它不是模型能力上限** | ⭐ 不许把保守值说成「模型支持 32k」 |
 * | ③ | ollama 提示文案**字面量冻结** | D4：下一个用户还会踩一遍 |
 * | ④ | 保守值来自**唯一出处**（sidecar 的 `context-window.ts`） | §10 单一机制 |
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';

import {
  LocalContextWindowHint,
  OLLAMA_RUNTIME_WINDOW_HINT,
  DECLARED_WINDOW_COPY,
  CONSERVATIVE_WINDOW_COPY,
} from '../LocalContextWindowHint';
// ⭐ 保守值的**唯一出处**（sidecar 的 `server/context-window.ts`）。
import { CONSERVATIVE_LOCAL_CONTEXT_WINDOW } from '@clawdao/clawdao/server/context-window';

describe('plan 171 D1③ — 本地模型窗口来源标注', () => {
  it('① 「用户声明」态：渲染声明值 + 来源标签', () => {
    render(
      <LocalContextWindowHint modelId="qwen3:8b" declaredContextWindow={65_536} />,
    );
    expect(screen.getByTestId('local-context-window-source').textContent).toBe(
      DECLARED_WINDOW_COPY,
    );
    expect(screen.getByTestId('local-context-window-line').textContent).toContain('65,536');
    // ⭐ 有声明时**不出现**保守兜底的解释。
    expect(screen.queryByTestId('local-context-window-caveat')).toBeNull();
  });

  it('② ⭐ 「保守兜底」态：渲染保守值 + 说清「这不是模型能力上限」', () => {
    render(<LocalContextWindowHint modelId="qwen3:8b" />);
    expect(screen.getByTestId('local-context-window-source').textContent).toBe(
      CONSERVATIVE_WINDOW_COPY,
    );
    const caveat = screen.getByTestId('local-context-window-caveat').textContent ?? '';
    expect(caveat).toContain('保守兜底');
    expect(caveat).toContain('探测不到');
    // ⚠️ 破坏点：把保守值说成「模型支持 32k」⇒ 用户以为自己的模型被降级了。
    expect(caveat).not.toContain('模型支持');
    expect(screen.getByTestId('local-context-window-line').textContent).toContain(
      CONSERVATIVE_LOCAL_CONTEXT_WINDOW.toLocaleString(),
    );
  });

  it('②b 非法声明值（0 / 负数 / NaN）⇒ 当作「没声明」', () => {
    for (const bad of [0, -1, Number.NaN]) {
      const { unmount } = render(
        <LocalContextWindowHint modelId="m" declaredContextWindow={bad} />,
      );
      expect(screen.getByTestId('local-context-window-source').textContent).toBe(
        CONSERVATIVE_WINDOW_COPY,
      );
      unmount();
    }
  });

  it('③ ollama 提示文案（字面量冻结）+ 非 ollama 不显示', () => {
    const { unmount } = render(<LocalContextWindowHint modelId="m" isOllama />);
    expect(screen.getByTestId('local-context-window-ollama-hint').textContent).toBe(
      OLLAMA_RUNTIME_WINDOW_HINT,
    );
    // ⭐ 关键事实：Ollama 的运行时窗口在它自己的 db.sqlite 里。
    expect(OLLAMA_RUNTIME_WINDOW_HINT).toContain('db.sqlite');
    expect(OLLAMA_RUNTIME_WINDOW_HINT).toContain('settings.context_length');
    unmount();

    render(<LocalContextWindowHint modelId="m" />);
    expect(screen.queryByTestId('local-context-window-ollama-hint')).toBeNull();
  });

  it('④ 保守值来自唯一出处（sidecar 的 context-window.ts）', () => {
    expect(CONSERVATIVE_LOCAL_CONTEXT_WINDOW).toBe(32_768);
  });
});
