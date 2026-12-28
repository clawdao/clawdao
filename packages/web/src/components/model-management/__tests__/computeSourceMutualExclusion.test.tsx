/**
 * 「算力来源」单选组 —— 两个控件**不能并存**（v1.0.33 / fix-13）。
 *
 * ── 用户诉求（2026-10-21）──────────────────────────────────────────────
 *   「应该是一单选框，两个开关不能并存 —— 使用官方算力，就不要使用自定义算力。」
 *
 * ── 之前为什么能并存 ──────────────────────────────────────────────────
 *   「使用亿检链官方算力」的真值是 `activeModelIds.llm === 官方条目 id`
 *   （全局：聊天 + 全体员工）；「使用自定义算力」的真值是一个 localStorage
 *   里的**界面显隐偏好**（零 store 副作用）—— 两者互不知情。
 *
 *   ⇒ 两个可以同时「开」；而官方算力开着时，自定义条目里的「设为默认」
 *   还能把 `activeModelIds.llm` 改回自有条目 ⇒ 官方总开关的「已开启」
 *   随之翻面 ⇒ **同一个开关出现两个真相**。
 *
 * ── 本守卫钉什么 ────────────────────────────────────────────────────────
 *   ① 两个控件是**同一个 radio group**（同 name）⇒ 浏览器层面互斥。
 *   ② **任意时刻恒有且只有一个选中**。
 *   ③ 选「自定义算力」会**真正**关掉官方算力（运行时也回到自定义），
 *      而不是只把界面切回来。
 *
 * Run with: yarn vitest run src/components/model-management/__tests__/computeSourceMutualExclusion.test.tsx
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { createElement } from 'react';

vi.mock('../../../services/tauri', () => ({ invoke: vi.fn() }));
const storeBin = new Map<string, any>();
vi.mock('../../../services/store', () => ({
  localStore: {
    getItem: vi.fn(async (k: string) => (storeBin.has(k) ? JSON.parse(storeBin.get(k)) : null)),
    setItem: vi.fn(async (k: string, v: any) => { storeBin.set(k, JSON.stringify(v)); }),
    removeItem: vi.fn(async (k: string) => { storeBin.delete(k); }),
  },
}));
let mockSessionToken: string | null = 'session-token';
vi.mock('../../../services/accountBridge', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDdnHubSessionToken: vi.fn(async () => mockSessionToken) };
});

import { OfficialGatewaySwitch } from '../OfficialGatewaySwitch';
import { CustomModelsSection } from '../CustomModelsSection';
import { COMPUTE_SOURCE_RADIO_NAME } from '../computeSource';
import modelReducer from '../../../store/modelSlice';
import employeeReducer from '../../../store/slices/employee.slice';
import officialGatewayReducer from '../../../store/officialGatewaySlice';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../../services/llm';
import type { ModelEntry } from '../../../services/llm';

const OFFICIAL_ENTRY: ModelEntry = {
  id: OFFICIAL_GATEWAY_ENTRY_ID,
  name: 'DDN 官方算力',
  providerId: 'ddn-official',
  type: 'llm',
  category: 'remote',
  baseUrl: 'https://limschain.com/api/v1',
  api: 'openai-completions',
  models: ['ERNIE-Bot-turbo'],
  defaultModel: 'ERNIE-Bot-turbo',
  enabled: true,
  capabilities: ['text-generation'],
} as ModelEntry;

const CUSTOM_ENTRY: ModelEntry = {
  id: 'api-llm-minimax-cn-1',
  name: 'minimax-cn',
  type: 'llm',
  category: 'api',
  baseUrl: 'https://api.minimax.cn/v1',
  api: 'openai-responses',
  models: ['MiniMax-M3.1-Flash'],
  defaultModel: 'MiniMax-M3.1-Flash',
  enabled: true,
  capabilities: ['text-generation'],
} as ModelEntry;

function makeStore(activeLlm: string | null) {
  return configureStore({
    reducer: {
      model: modelReducer,
      employee: employeeReducer,
      officialGateway: officialGatewayReducer,
    },
    preloadedState: {
      model: {
        entries: [OFFICIAL_ENTRY, CUSTOM_ENTRY],
        activeModelIds: { llm: activeLlm, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
        loaded: true,
      },
      employee: { items: [], loading: false, error: null, activeEmployeeId: null },
      officialGateway: {
        balance: null,
        status: 'idle',
        error: null,
        balanceError: null,
        syncReason: null,
      },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
}

function renderPage(activeLlm: string | null) {
  const store = makeStore(activeLlm);
  render(
    createElement(
      Provider,
      { store },
      createElement(
        'div',
        null,
        createElement(OfficialGatewaySwitch, null),
        createElement(
          CustomModelsSection,
          { hasCustomEntries: true },
          createElement('div', { 'data-testid': 'custom-area' }, '+ 添加模型'),
        ),
      ),
    ),
  );
  return store;
}

beforeEach(() => {
  storeBin.clear();
  mockSessionToken = 'session-token';
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('算力来源 — ① 同一个 radio group', () => {
  it('两个控件都是 radio，且共用同一个 name', () => {
    renderPage(null);
    const official = screen.getByLabelText('使用亿检链官方算力') as HTMLInputElement;
    const custom = screen.getByLabelText('使用自定义算力') as HTMLInputElement;

    expect(official.type).toBe('radio');
    expect(custom.type).toBe('radio');
    expect(official.name).toBe(COMPUTE_SOURCE_RADIO_NAME);
    expect(custom.name).toBe(COMPUTE_SOURCE_RADIO_NAME);
  });
});

describe('算力来源 — ② 恒有且只有一个选中', () => {
  it('官方算力在用 ⇒ 只有官方选中，自定义区不渲染', () => {
    renderPage(OFFICIAL_GATEWAY_ENTRY_ID);
    const official = screen.getByLabelText('使用亿检链官方算力') as HTMLInputElement;
    const custom = screen.getByLabelText('使用自定义算力') as HTMLInputElement;

    expect(official.checked).toBe(true);
    expect(custom.checked).toBe(false);
    expect(screen.queryByTestId('custom-area')).toBeNull();
  });

  it('官方算力不在用 ⇒ 只有自定义选中，自定义区在渲染树里', () => {
    renderPage('api-llm-minimax-cn-1');
    const official = screen.getByLabelText('使用亿检链官方算力') as HTMLInputElement;
    const custom = screen.getByLabelText('使用自定义算力') as HTMLInputElement;

    expect(official.checked).toBe(false);
    expect(custom.checked).toBe(true);
    expect(screen.getByTestId('custom-area')).toBeInTheDocument();
  });
});

describe('算力来源 — ③ 选「自定义算力」会真正关掉官方算力', () => {
  it('⚠️ 破坏点：切到自定义 ⇒ activeModelIds.llm 离开网关条目，且两个 radio 换位', async () => {
    const store = renderPage(OFFICIAL_GATEWAY_ENTRY_ID);
    expect(store.getState().model.activeModelIds.llm).toBe(OFFICIAL_GATEWAY_ENTRY_ID);

    fireEvent.click(screen.getByLabelText('使用自定义算力'));

    await waitFor(() => {
      expect(store.getState().model.activeModelIds.llm).not.toBe(OFFICIAL_GATEWAY_ENTRY_ID);
    });

    const official = screen.getByLabelText('使用亿检链官方算力') as HTMLInputElement;
    const custom = screen.getByLabelText('使用自定义算力') as HTMLInputElement;
    expect(official.checked).toBe(false);
    expect(custom.checked).toBe(true);
    expect(screen.getByTestId('custom-area')).toBeInTheDocument();
  });

  it('⚠️ 破坏点：官方算力在用时，自定义条目列表**不渲染** ⇒ 「设为默认」点不到', () => {
    // 这是「两个并存」在数据层的那条路径：自定义条目的「设为默认」会把
    // activeModelIds.llm 从网关条目改回自有条目 ⇒ 官方总开关翻面。
    renderPage(OFFICIAL_GATEWAY_ENTRY_ID);
    expect(screen.queryByText('+ 添加模型')).toBeNull();
    expect(screen.queryByTestId('custom-area')).toBeNull();
  });
});
