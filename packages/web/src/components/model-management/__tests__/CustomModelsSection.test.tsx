/**
 * CustomModelsSection — 「使用自定义算力」在**算力来源单选组**里的契约。
 *
 * ⚠️ 契约已变更（v1.0.33 / fix-13，用户诉求：「应该是一单选框，两个开关不能并存」）：
 *   旧契约：这是一个**可反复开关的显隐开关**（落盘偏好 localStorage）。
 *   新契约：它是 radio group「算力来源」里的**一项**，恒有且只有一个选中。
 *
 * 承重事实三条：
 *
 *   ① **官方算力在用时，整块自定义 UI 不进渲染树**。
 *      改成 `hidden` / `max-h-0` / `<details>`（折叠）在**视觉上几乎一样**，
 *      却把「不渲染」这个契约悄悄换掉了 ⇒ 本文件用 `container` 的**实际子节点**判。
 *
 *   ② **选「自定义算力」会真正关掉官方算力**（而不只是把界面切回来）。
 *      只改界面不改运行时 = 两个开关又并存了 —— 那正是本次要消灭的缺陷。
 *
 *   ③ **绝不动用户的模型配置**：选来源不删条目、不改 `enabled`、不改默认模型。
 *
 * Run with: yarn vitest run src/components/model-management/__tests__/CustomModelsSection.test.tsx
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { createElement } from 'react';
import type { ReactNode } from 'react';

// ⚠️ 总开关的落盘路径（`persistModels` → `saveModels` → localStore）要能跑，
// 否则 thunk 会在写盘那一步 reject，把「关掉官方算力」这件事挡在断言之外。
vi.mock('../../../services/tauri', () => ({ invoke: vi.fn() }));
const storeBin = new Map<string, any>();
vi.mock('../../../services/store', () => ({
  localStore: {
    getItem: vi.fn(async (k: string) => (storeBin.has(k) ? JSON.parse(storeBin.get(k)) : null)),
    setItem: vi.fn(async (k: string, v: any) => { storeBin.set(k, JSON.stringify(v)); }),
    removeItem: vi.fn(async (k: string) => { storeBin.delete(k); }),
  },
}));

import { CustomModelsSection } from '../CustomModelsSection';
import { COMPUTE_SOURCE_RADIO_NAME } from '../computeSource';
import modelReducer from '../../../store/modelSlice';
import employeeReducer from '../../../store/slices/employee.slice';
import type { ModelEntry } from '../../../services/llm';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../../services/llm';

function entry(over: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'e1',
    name: 'DeepSeek',
    type: 'llm',
    category: 'api',
    enabled: true,
    models: [ 'deepseek-chat' ],
    ...over,
  } as ModelEntry;
}

const OFFICIAL_ENTRY = entry({
  id: OFFICIAL_GATEWAY_ENTRY_ID,
  name: 'DDN 官方算力',
  providerId: 'ddn-official',
  category: 'remote',
  enabled: true,
  models: [ 'ERNIE-Bot-turbo' ],
});

function makeStore(entries: ModelEntry[], activeLlm: string | null) {
  return configureStore({
    reducer: { model: modelReducer, employee: employeeReducer },
    preloadedState: {
      model: {
        entries,
        activeModelIds: { llm: activeLlm, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
        loaded: true,
      },
      employee: { items: [], loading: false, error: null, activeEmployeeId: null },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
}

/** 自定义区的替身：每个可辨认的构件各一个标记，便于逐个断言消失。 */
function CustomArea({ children }: { children?: ReactNode }) {
  return (
    <div data-testid="custom-area">
      <button type="button">大模型</button>
      <button type="button">云端模型</button>
      <button type="button">远程模型</button>
      <button type="button">本地模型</button>
      <button type="button">+ 添加模型</button>
      <div data-testid="custom-entry">DeepSeek</div>
    </div>
  );
}

function renderSection(opts: { hasCustomEntries: boolean; store?: any }) {
  const store = opts.store ?? makeStore([], null);
  const view = render(
    createElement(
      Provider,
      { store },
      createElement(
        CustomModelsSection,
        { hasCustomEntries: opts.hasCustomEntries },
        createElement(CustomArea),
      ),
    ),
  );
  return { store, view };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CustomModelsSection — ① 官方算力在用时，整块自定义 UI 不渲染', () => {
  it('⚠️ 破坏点：官方算力开着 ⇒ children 完全不在渲染树里', () => {
    const store = makeStore([ entry({ id: 'e1' }), OFFICIAL_ENTRY ], OFFICIAL_GATEWAY_ENTRY_ID);
    renderSection({ hasCustomEntries: true, store });

    // 用 `container` 判**渲染树**，而不是 `toBeVisible()` ——
    // 「折叠 / hidden class」的变异能骗过可见性断言，骗不过这个。
    expect(screen.queryByTestId('custom-area')).toBeNull();
    expect(screen.queryByText('+ 添加模型')).toBeNull();
    for (const label of [ '大模型', '云端模型', '远程模型', '本地模型' ]) {
      expect(screen.queryByText(label), `${label} Tab 还在渲染树里`).toBeNull();
    }
  });

  it('反向：官方算力没开 ⇒ 自定义区在渲染树里', () => {
    renderSection({ hasCustomEntries: true, store: makeStore([ entry({ id: 'e1' }) ], 'e1') });
    expect(screen.getByTestId('custom-area')).toBeInTheDocument();
  });

  it('反向自证：控件自己必须还在（否则用户没法切回来）', () => {
    const store = makeStore([ entry({ id: 'e1' }), OFFICIAL_ENTRY ], OFFICIAL_GATEWAY_ENTRY_ID);
    renderSection({ hasCustomEntries: true, store });
    expect(screen.getByLabelText('使用自定义算力')).toBeInTheDocument();
    expect(screen.getByText('使用自定义算力')).toBeInTheDocument();
    expect(screen.getByText('已关闭')).toBeInTheDocument();
  });

  it('控件是 **radio** 且与官方算力同一个 name（浏览器层面才是一组单选框）', () => {
    renderSection({ hasCustomEntries: true, store: makeStore([ entry({ id: 'e1' }) ], 'e1') });
    const radio = screen.getByLabelText('使用自定义算力') as HTMLInputElement;
    expect(radio.type).toBe('radio');
    expect(radio.name).toBe(COMPUTE_SOURCE_RADIO_NAME);
  });

  it('提示文案不许承诺「关掉会删配置」——那会让用户不敢关', () => {
    renderSection({ hasCustomEntries: false, store: makeStore([], null) });
    const html = document.body.innerHTML;
    expect(html).toContain('不会被删除');
    for (const forbidden of [ '会删除', '将被删除', '永久删除' ]) {
      expect(html, `出现了不该出现的措辞「${forbidden}」`).not.toContain(forbidden);
    }
  });
});

describe('CustomModelsSection — ② 选「自定义算力」会真正关掉官方算力', () => {
  it('⚠️ 破坏点：官方算力开着时选自定义 ⇒ activeModelIds.llm 必须离开网关条目', async () => {
    const store = makeStore([ entry({ id: 'e1' }), OFFICIAL_ENTRY ], OFFICIAL_GATEWAY_ENTRY_ID);
    renderSection({ hasCustomEntries: true, store });

    expect(store.getState().model.activeModelIds.llm).toBe(OFFICIAL_GATEWAY_ENTRY_ID);

    fireEvent.click(screen.getByLabelText('使用自定义算力'));

    await waitFor(() => {
      expect(
        store.getState().model.activeModelIds.llm,
        '界面切回自定义、运行时还挂着官方算力 ⇒ 两个开关又并存了',
      ).not.toBe(OFFICIAL_GATEWAY_ENTRY_ID);
    });
  });

  it('自定义区随之出现（官方算力不在用了 ⇒ 自己的模型该露出来）', async () => {
    const store = makeStore([ entry({ id: 'e1' }), OFFICIAL_ENTRY ], OFFICIAL_GATEWAY_ENTRY_ID);
    renderSection({ hasCustomEntries: true, store });

    expect(screen.queryByTestId('custom-area')).toBeNull();
    fireEvent.click(screen.getByLabelText('使用自定义算力'));
    await waitFor(() => {
      expect(screen.getByTestId('custom-area')).toBeInTheDocument();
    });
  });

  it('官方算力**没开**时选自定义 ⇒ 不该派发任何 action（不必回滚，本来就没开）', () => {
    const store = makeStore([ entry({ id: 'e1' }) ], 'e1');
    const spy = vi.spyOn(store, 'dispatch' as never);
    renderSection({ hasCustomEntries: true, store });

    spy.mockClear();
    fireEvent.click(screen.getByLabelText('使用自定义算力'));

    expect(spy, '官方算力本来就没开，切来源不需要任何写操作').not.toHaveBeenCalled();
  });
});

describe('CustomModelsSection — ③ 选来源不得改动用户的模型配置', () => {
  const entries = [ entry({ id: 'e1', enabled: true }), entry({ id: 'e2', name: 'Ollama', enabled: false }) ];

  it('⚠️ 破坏点：选一次自定义 ⇒ entries 与 enabled 一字不动', () => {
    const store = makeStore(entries, 'e1');
    renderSection({ hasCustomEntries: true, store });

    const before = JSON.stringify(store.getState().model.entries);

    fireEvent.click(screen.getByLabelText('使用自定义算力'));

    const after = JSON.stringify(store.getState().model.entries);
    expect(
      after,
      '选算力来源只是「用哪边的算力」，不该删条目、不该改 enabled、不该动默认模型',
    ).toBe(before);
    expect(store.getState().model.entries.map((e) => e.enabled)).toEqual([ true, false ]);
    expect(store.getState().model.activeModelIds.llm).toBe('e1');
  });

  it('反向自证：夹具真的带着非默认状态（否则上面那条恒真）', () => {
    const store = makeStore(entries, 'e1');
    const s = store.getState().model;
    expect(s.activeModelIds.llm).toBe('e1');
    expect(entries.map((e) => e.enabled)).toEqual([ true, false ]);
    expect(s.entries.find((e) => e.id === 'e2')!.enabled).toBe(false);
  });
});
