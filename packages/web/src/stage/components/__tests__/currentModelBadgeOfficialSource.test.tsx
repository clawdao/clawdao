/**
 * plan 196 P0-2 —— CEO 模型徽标在**官方算力开启**时的两件事：
 *
 *   ① **标签不许撒谎**：徽标走 `resolveModelConfig`（与聊天同一条链）。
 *      此前它用 `modelStateFromEntries(modelEntries)`（**不带** activeModelIds）
 *      ⇒ `activeModelIds.llm` 恒为 null ⇒ resolver 第 0 步永不触发
 *      ⇒ 官方算力开着时徽标仍显示 CEO 自己那条自定义绑定，而实际请求走官方网关。
 *
 *   ② **选了要真生效**：官方算力开启时写员工 pin 会被 resolver 第 0 步吞掉
 *      ⇒ 改写官方条目的 `defaultModel`（`selectOfficialGatewayModel`），
 *      且**不许**再发 `employee_update`。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';

const invokeMock = vi.fn(async (cmd: string, args: any) => {
  if (cmd === 'employee_update') {
    return {
      id: args?.input?.id,
      name: 'Alex',
      role: 'director',
      modelProvider: args?.input?.modelProvider,
      modelName: args?.input?.modelName,
    };
  }
  return null;
});

vi.mock('../../../services/tauri', () => ({
  invoke: (cmd: string, args?: any) => invokeMock(cmd, args),
}));

vi.mock('../../../services/store', () => ({
  localStore: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  },
}));

import { CurrentModelBadge } from '../CurrentModelBadge';
import modelReducer, { addModel, setActiveModel } from '../../../store/modelSlice';
import employeeReducer from '../../../store/slices/employee.slice';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../../services/llm';
import type { ModelEntry } from '../../../services/llm';

const CUSTOM_ENTRY: ModelEntry = {
  id: 'entry-deepseek',
  name: 'DeepSeek',
  providerId: 'deepseek',
  type: 'llm',
  category: 'api',
  enabled: true,
  models: ['deepseek-flash', 'deepseek-chat'],
  defaultModel: 'deepseek-flash',
};

const OFFICIAL_ENTRY: ModelEntry = {
  id: OFFICIAL_GATEWAY_ENTRY_ID,
  name: '亿检链官方算力',
  providerId: 'ddn-official',
  type: 'llm',
  category: 'remote',
  enabled: true,
  models: ['ERNIE-Bot-turbo', 'qwen-max'],
  defaultModel: 'ERNIE-Bot-turbo',
};

const CEO = {
  id: 'ceo-1',
  name: 'Alex',
  role: 'director',
  modelProvider: 'deepseek',
  modelName: 'deepseek-flash',
} as any;

function makeStore(activeLlmId: string | null) {
  const store = configureStore({
    reducer: {
      model: modelReducer,
      employee: employeeReducer,
      settings: (s = { activeTab: 'model' }) => s,
    },
  });
  store.dispatch(addModel(CUSTOM_ENTRY));
  store.dispatch(addModel(OFFICIAL_ENTRY));
  store.dispatch(setActiveModel({ type: 'llm', entryId: activeLlmId }));
  return store;
}

function renderBadge(activeLlmId: string | null) {
  const store = makeStore(activeLlmId);
  render(
    <Provider store={store}>
      <CurrentModelBadge variant="composer" ceo={CEO} modelEntries={store.getState().model.entries} />
    </Provider>,
  );
  return store;
}

afterEach(() => {
  cleanup();
  invokeMock.mockClear();
});

describe('plan 196 P0-2 · CEO 徽标在官方算力开启时', () => {
  it('标签显示**实际会用**的官方模型（不是 CEO 自己那条自定义绑定）', () => {
    renderBadge(OFFICIAL_GATEWAY_ENTRY_ID);
    const chip = screen.getByTestId('composer-model-chip');
    expect(chip.textContent).toContain('ERNIE-Bot-turbo');
    expect(chip.textContent).not.toContain('deepseek-flash');
  });

  it('官方开启时点选官方模型 ⇒ 改写官方条目 defaultModel，且**不写员工 pin**', async () => {
    const store = renderBadge(OFFICIAL_GATEWAY_ENTRY_ID);

    fireEvent.click(screen.getByRole('button', { name: '修改模型' }));
    // 弹窗只列官方模型
    expect(screen.queryByText('deepseek-flash')).toBeNull();
    fireEvent.click(screen.getByText('qwen-max'));

    await waitFor(() => {
      const entry = store
        .getState()
        .model.entries.find((e) => e.id === OFFICIAL_GATEWAY_ENTRY_ID);
      expect(entry?.defaultModel).toBe('qwen-max');
    });
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === 'employee_update'),
      '官方算力开启时写员工 pin 会被 resolver 第 0 步吞掉 ⇒ 不许再发',
    ).toHaveLength(0);
  });

  it('官方关闭时行为不变：点选自定义模型仍写员工 pin', async () => {
    renderBadge('entry-deepseek');

    fireEvent.click(screen.getByRole('button', { name: '修改模型' }));
    fireEvent.click(screen.getByText('deepseek-chat'));

    await waitFor(() => {
      expect(invokeMock.mock.calls.filter(([cmd]) => cmd === 'employee_update')).toHaveLength(1);
    });
    const [, args] = invokeMock.mock.calls.find(([cmd]) => cmd === 'employee_update') as any[];
    expect(args.input).toMatchObject({
      id: 'ceo-1',
      modelProvider: 'deepseek',
      modelName: 'deepseek-chat',
    });
  });
});
