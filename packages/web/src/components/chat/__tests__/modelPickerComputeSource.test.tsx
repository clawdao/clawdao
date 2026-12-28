/**
 * plan 196 P0-2 —— 模型选择器必须**按算力来源过滤**（消灭「假选择」）。
 *
 * ── 缺陷（2026-12-18 用户实测）────────────────────────────────────────────
 * 算力来源开关已经互斥，但选择器**完全不过滤**：官方算力开着时弹窗里照样
 * 列着 deepseek-flash / Ollama 等自定义条目。用户选中后：
 *   · CEO 徽标这条路 —— `resolver.ts` 第 0 步吞掉 pin ⇒ 选了等于没选；
 *   · 员工设置这条路 —— pin 生效，会把**自定义 Key** 用起来
 *     ⇒ 官方算力开着却不消耗官方算力 ⇒ 算力监控永远没数。
 *
 * ⇒ 口径：算力来源开关是唯一真值；选择器只列当前来源下可用的模型。
 *
 * ── 为什么断言渲染而不是断言 helper ───────────────────────────────────────
 * 与 `modelPickerChatCapable.test.tsx` 同款理由：过滤必须住在**共用组件内部**
 * 才可能「调用点漏不掉」。这里直接渲染组件，喂「官方 + 自定义」两份条目。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { ModelPickerPopover } from '../ModelPickerPopover';
import type { ModelEntry } from '../../../services/llm';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../../services/llm';

const CUSTOM_ENTRY: ModelEntry = {
  id: 'api-llm-deepseek-1',
  name: 'DeepSeek',
  type: 'llm',
  category: 'api',
  baseUrl: 'https://api.deepseek.com/v1',
  models: ['deepseek-flash', 'deepseek-chat'],
  enabled: true,
};

const OFFICIAL_ENTRY: ModelEntry = {
  id: OFFICIAL_GATEWAY_ENTRY_ID,
  name: '亿检链官方算力',
  providerId: 'ddn-official',
  type: 'llm',
  category: 'remote',
  baseUrl: 'https://www.limschain.com/api/v1',
  models: ['ERNIE-Bot-turbo', 'qwen-max'],
  defaultModel: 'ERNIE-Bot-turbo',
  enabled: true,
};

const noop = () => {};

/** 只挂一个 `model` 切片（弹窗只读 `state.model.activeModelIds.llm`）。 */
function makeStore(activeLlmId: string | null) {
  return configureStore({
    reducer: {
      model: (
        state = { entries: [], activeModelIds: { llm: activeLlmId } },
      ) => state,
    },
    preloadedState: {
      model: { entries: [], activeModelIds: { llm: activeLlmId } },
    } as any,
  });
}

function renderPicker(activeLlmId: string | null, onSelect = noop) {
  return render(
    <Provider store={makeStore(activeLlmId)}>
      <ModelPickerPopover
        title="选择 CEO 的模型"
        entries={[CUSTOM_ENTRY, OFFICIAL_ENTRY]}
        onSelect={onSelect}
        onClose={noop}
      />
    </Provider>,
  );
}

describe('plan 196 P0-2 · ModelPickerPopover 按算力来源过滤', () => {
  it('官方算力开启 ⇒ 只列官方白名单模型，自定义模型一个都不出现', () => {
    renderPicker(OFFICIAL_GATEWAY_ENTRY_ID);

    expect(screen.getByText('ERNIE-Bot-turbo')).toBeInTheDocument();
    expect(screen.getByText('qwen-max')).toBeInTheDocument();
    expect(screen.queryByText('deepseek-flash')).toBeNull();
    expect(screen.queryByText('deepseek-chat')).toBeNull();
  });

  it('官方算力关闭 ⇒ 官方入口不出现（避免「选了官方模型但开关是自定义」）', () => {
    renderPicker('api-llm-deepseek-1');

    expect(screen.getByText('deepseek-flash')).toBeInTheDocument();
    expect(screen.queryByText('ERNIE-Bot-turbo')).toBeNull();
    expect(screen.queryByText('qwen-max')).toBeNull();
  });

  it('读不到 activeModelIds（最小 store / 冷启动）⇒ 按自定义算力处理，不炸渲染', () => {
    render(
      <Provider store={configureStore({ reducer: { settings: (s = {}) => s } })}>
        <ModelPickerPopover
          title="选择 CEO 的模型"
          entries={[CUSTOM_ENTRY, OFFICIAL_ENTRY]}
          onSelect={noop}
          onClose={noop}
        />
      </Provider>,
    );

    expect(screen.getByText('deepseek-flash')).toBeInTheDocument();
    expect(screen.queryByText('ERNIE-Bot-turbo')).toBeNull();
  });

  it('官方开启时选中官方模型仍回传正确的 entry / providerId / model', () => {
    const onSelect = vi.fn();
    renderPicker(OFFICIAL_GATEWAY_ENTRY_ID, onSelect);

    fireEvent.click(screen.getByText('qwen-max'));
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: 'ddn-official',
        model: 'qwen-max',
        entry: expect.objectContaining({ id: OFFICIAL_GATEWAY_ENTRY_ID }),
      }),
    );
  });

  it('官方开启但目录一个模型都没有 ⇒ 直说「尚未同步」，不是「没有匹配项」', () => {
    render(
      <Provider store={makeStore(OFFICIAL_GATEWAY_ENTRY_ID)}>
        <ModelPickerPopover
          title="选择 CEO 的模型"
          entries={[{ ...OFFICIAL_ENTRY, models: [], defaultModel: undefined }]}
          onSelect={noop}
          onClose={noop}
        />
      </Provider>,
    );

    expect(screen.getByText(/官方算力模型列表尚未同步/)).toBeInTheDocument();
    expect(screen.queryByText('没有匹配项')).toBeNull();
  });
});
