/**
 * G2 —— 模型选择器（ModelPickerPopover）不得展示「已知非对话」的 Ollama 模型。
 *
 * 现场问题（2026-11 用户实测）：CEO 模型弹窗里 `x/flux2-klein:latest`
 * （图像生成模型，capabilities:["image"]）和对话模型并排可点；用户选中后
 * 发消息收到裸 400 `does not support chat`。
 *
 * 为什么断言渲染而不是断言 helper：`ModelPickerPopover` 是**唯一**的模型
 * 弹窗实现（CEO 徽标 / 员工设置都渲染它，见 `perSessionOverrideWiring.test.ts`
 * 的「只有一份」守卫），过滤放在组件内部 ⇒ 任何调用点都无法漏掉。
 * 这里直接渲染组件，喂一个「能力已知」的 Ollama 条目，断言 flux 不可见。
 *
 * ⭐ v1.0.40 / plan 196 P0-2：组件现在会读 `state.model.activeModelIds.llm`
 * （算力来源过滤）⇒ **必须**有 redux Provider。这里挂一个**没有** `model`
 * 切片的最小 store ⇒ 走「读不到 ⇒ 自定义算力」分支，本文件原有断言不受影响。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { ModelPickerPopover } from '../ModelPickerPopover';
import type { ModelEntry } from '../../../services/llm';

function ollamaEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'api-llm-ollama-1',
    name: 'Ollama',
    type: 'llm',
    category: 'api',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['llama3', 'x/flux2-klein:latest'],
    modelMeta: {
      'llama3': { capabilities: ['completion', 'tools'] },
      'x/flux2-klein:latest': { capabilities: ['image'] },
    },
    enabled: true,
    ...overrides,
  };
}

const noop = () => {};

const minimalStore = configureStore({ reducer: { settings: (s = {}) => s } });

/** 统一渲染入口（组件读 store ⇒ 必须包 Provider）。 */
function renderPicker(props: React.ComponentProps<typeof ModelPickerPopover>) {
  return render(
    <Provider store={minimalStore}>
      <ModelPickerPopover {...props} />
    </Provider>,
  );
}

describe('G2 ModelPickerPopover — Ollama 非对话模型不可选', () => {
  it('capabilities=["image"] 的模型不出现在候选里，对话模型照常出现', () => {
    renderPicker({
      title: '选择 CEO 的模型',
      entries: [ollamaEntry()],
      onSelect: noop,
      onClose: noop,
    });

    expect(screen.getByText('llama3')).toBeInTheDocument();
    expect(screen.queryByText('x/flux2-klein:latest')).toBeNull();
  });

  it('⚠️ fail-open：没有能力元数据（未探测 / 探测失败）的模型仍然可选', () => {
    renderPicker({
      title: '选择 CEO 的模型',
      entries: [ollamaEntry({ models: ['mystery-model'], modelMeta: undefined })],
      onSelect: noop,
      onClose: noop,
    });

    expect(screen.getByText('mystery-model')).toBeInTheDocument();
  });

  it('非 Ollama provider 的模型一个都不少（过滤不误伤）', () => {
    const openai: ModelEntry = {
      id: 'api-llm-openai-1',
      name: 'OpenAI',
      type: 'llm',
      category: 'api',
      baseUrl: 'https://api.openai.com/v1',
      models: ['gpt-4o', 'gpt-4o-mini'],
      enabled: true,
    };
    renderPicker({
      title: '选择该员工的模型',
      entries: [ollamaEntry(), openai],
      onSelect: noop,
      onClose: noop,
    });

    expect(screen.getByText('llama3')).toBeInTheDocument();
    expect(screen.getByText('gpt-4o')).toBeInTheDocument();
    expect(screen.getByText('gpt-4o-mini')).toBeInTheDocument();
    expect(screen.queryByText('x/flux2-klein:latest')).toBeNull();
  });

  it('选中可见模型仍然回传正确的 providerId + model（过滤没破坏交互）', () => {
    const onSelect = vi.fn();
    renderPicker({
      title: '选择 CEO 的模型',
      entries: [ollamaEntry()],
      onSelect,
      onClose: noop,
    });

    fireEvent.click(screen.getByText('llama3'));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ providerId: 'ollama', model: 'llama3' }),
    );
  });
});
