/**
 * plan 196 P0-2 —— `selectOfficialGatewayModel` 的承重行为。
 *
 * 为什么需要它：官方算力开启时 `resolver.ts` 第 0 步**吞掉**员工 pin，
 * 「选哪个官方模型」的真值只能是官方条目的 `defaultModel`。
 * 于是这个 thunk 承担三件事：
 *   ① 写入 `defaultModel`（否则「选了等于没选」）；
 *   ② **拒绝白名单外的模型**（否则请求打到网关被 403 `model_not_in_allowlist`，
 *      选的时候不报错、用的时候才炸）；
 *   ③ 落盘（否则重启即回落成列表首项 —— 与开关状态丢失同款事故）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

const setItem = vi.fn(async () => {});

vi.mock('../../services/tauri', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('../../services/store', () => ({
  localStore: {
    getItem: vi.fn(async () => null),
    setItem: (k: string, v: unknown) => setItem(k, v),
    removeItem: vi.fn(async () => {}),
  },
}));

import modelReducer, { addModel, setActiveModel } from '../modelSlice';
import { selectOfficialGatewayModel } from '../officialGatewayThunks';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm';
import type { ModelEntry } from '../../services/llm';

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

function makeStore() {
  const store = configureStore({ reducer: { model: modelReducer } });
  store.dispatch(addModel(OFFICIAL_ENTRY));
  store.dispatch(setActiveModel({ type: 'llm', entryId: OFFICIAL_GATEWAY_ENTRY_ID }));
  return store;
}

const entryOf = (store: ReturnType<typeof makeStore>) =>
  store.getState().model.entries.find((e) => e.id === OFFICIAL_GATEWAY_ENTRY_ID);

beforeEach(() => setItem.mockClear());

describe('plan 196 P0-2 · selectOfficialGatewayModel', () => {
  it('白名单内的模型 ⇒ 写入 defaultModel 并落盘', async () => {
    const store = makeStore();
    await store.dispatch(selectOfficialGatewayModel('qwen-max')).unwrap();

    expect(entryOf(store)?.defaultModel).toBe('qwen-max');
    expect(setItem, '必须落盘，否则重启即回落成列表首项').toHaveBeenCalled();
  });

  it('白名单外的模型 ⇒ 拒绝，且**不改** defaultModel', async () => {
    const store = makeStore();
    await expect(
      store.dispatch(selectOfficialGatewayModel('deepseek-flash')).unwrap(),
    ).rejects.toThrow(/不在官方白名单/);

    expect(entryOf(store)?.defaultModel).toBe('ERNIE-Bot-turbo');
  });

  it('官方条目还没初始化 ⇒ 明确报错（不许静默 no-op）', async () => {
    const store = configureStore({ reducer: { model: modelReducer } });
    await expect(store.dispatch(selectOfficialGatewayModel('qwen-max')).unwrap()).rejects.toThrow(
      /尚未初始化/,
    );
  });

  it('幂等：选中的就是当前默认 ⇒ 不重复落盘', async () => {
    const store = makeStore();
    await store.dispatch(selectOfficialGatewayModel('ERNIE-Bot-turbo')).unwrap();
    expect(setItem).not.toHaveBeenCalled();
  });
});
