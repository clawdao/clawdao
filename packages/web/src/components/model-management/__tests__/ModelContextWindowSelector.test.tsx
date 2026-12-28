/**
 * `__tests__/ModelContextWindowSelector.test.tsx` —— 按模型选择上下文窗口的守卫。
 *
 * 覆盖：
 * ① 远程未声明 ⇒ 自动态 + 不写 modelMeta
 * ② 选档位（300K / 600K / 1M）⇒ 写进 modelMeta[modelId].contextWindow，保留其他字段
 * ③ 回「自动」⇒ 删除 contextWindow（但保留 capabilities）
 * ④ 自定义非法值 ⇒ 报错不提交；合法值 ⇒ 提交
 * ⑤ 本地模型沿用保守兜底标注 + ollama 提示
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';

import {
  ModelContextWindowSelector,
  withContextWindow,
  formatWindowLabel,
} from '../ModelContextWindowSelector';
import { CONSERVATIVE_WINDOW_COPY } from '../LocalContextWindowHint';
import type { ModelEntry } from '../../../services/llm';

function entry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'e-aliyun',
    name: 'Aliyun',
    providerId: 'aliyun',
    baseUrl: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1',
    models: ['deepseek-v4.1-flash-1214'],
    category: 'api',
    enabled: true,
    ...overrides,
  } as ModelEntry;
}

describe('ModelContextWindowSelector — 按模型选择上下文窗口', () => {
  it('① 远程未声明 ⇒ 自动态，不显示设计性说明文案', () => {
    const onCommit = vi.fn();
    render(
      <ModelContextWindowSelector
        entry={entry()}
        modelId="deepseek-v4.1-flash-1214"
        onCommit={onCommit}
      />,
    );
    expect((screen.getByTestId('model-context-window-select') as HTMLSelectElement).value).toBe('auto');
    expect(screen.queryByTestId('model-context-window-auto')).toBeNull();
    expect(screen.getByTestId('model-context-window-selector').textContent).not.toContain('真值表');
    expect(screen.getByTestId('model-context-window-selector').textContent).not.toContain('128k');
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('② 选 300K 档位 ⇒ 只改该模型的 contextWindow，保留 capabilities', () => {
    const onCommit = vi.fn();
    const e = entry({
      modelMeta: { 'deepseek-v4.1-flash-1214': { capabilities: ['image'] } },
    });
    render(
      <ModelContextWindowSelector
        entry={e}
        modelId="deepseek-v4.1-flash-1214"
        onCommit={onCommit}
      />,
    );
    fireEvent.change(screen.getByTestId('model-context-window-select'), { target: { value: '300000' } });
    expect(onCommit).toHaveBeenCalledWith({
      'deepseek-v4.1-flash-1214': { capabilities: ['image'], contextWindow: 300_000 },
    });
  });

  it('③ 已有声明时回「自动」⇒ 删除 contextWindow，保留其他字段', () => {
    const onCommit = vi.fn();
    const e = entry({
      modelMeta: { 'deepseek-v4.1-flash-1214': { contextWindow: 600_000, maxTokens: 32_000 } },
    });
    render(
      <ModelContextWindowSelector
        entry={e}
        modelId="deepseek-v4.1-flash-1214"
        onCommit={onCommit}
      />,
    );
    expect((screen.getByTestId('model-context-window-select') as HTMLSelectElement).value).toBe('600000');
    fireEvent.change(screen.getByTestId('model-context-window-select'), { target: { value: 'auto' } });
    expect(onCommit).toHaveBeenCalledWith({
      'deepseek-v4.1-flash-1214': { maxTokens: 32_000 },
    });
  });

  it('④ 自定义非法值报错不提交；合法值提交', () => {
    const onCommit = vi.fn();
    render(
      <ModelContextWindowSelector
        entry={entry()}
        modelId="deepseek-v4.1-flash-1214"
        onCommit={onCommit}
      />,
    );
    fireEvent.change(screen.getByTestId('model-context-window-select'), { target: { value: 'custom' } });
    const input = screen.getByTestId('model-context-window-custom');
    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.click(screen.getByText('确定'));
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByText(/请输入/)).toBeTruthy();

    fireEvent.change(input, { target: { value: '400000' } });
    fireEvent.click(screen.getByText('确定'));
    expect(onCommit).toHaveBeenCalledWith({
      'deepseek-v4.1-flash-1214': { contextWindow: 400_000 },
    });
  });

  it('⑤ 本地模型沿用保守兜底标注（§10 单一机制，不另写一份）', () => {
    render(
      <ModelContextWindowSelector
        entry={entry({ category: 'local', baseUrl: undefined })}
        modelId="qwen3:8b"
        onCommit={vi.fn()}
      />,
    );
    expect(screen.getByTestId('local-context-window-source').textContent).toBe(CONSERVATIVE_WINDOW_COPY);
    expect((screen.getByTestId('model-context-window-select') as HTMLSelectElement).value).toBe('auto');
  });

  it('⑥ withContextWindow / formatWindowLabel 纯函数', () => {
    expect(withContextWindow(undefined, 'm', 1_000_000)).toEqual({ m: { contextWindow: 1_000_000 } });
    expect(withContextWindow({ m: { contextWindow: 1_000_000 } }, 'm', undefined)).toEqual({});
    expect(formatWindowLabel(300_000)).toBe('300K');
    expect(formatWindowLabel(1_000_000)).toBe('1M');
    expect(formatWindowLabel(32_768)).toBe('32,768');
  });
});
