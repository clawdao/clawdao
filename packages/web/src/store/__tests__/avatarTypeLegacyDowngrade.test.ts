/**
 * avatarTypeLegacyDowngrade.test.ts — v1.0.39 / plan 187（P0-1 Live2D 清零）
 *
 * ## 为什么要有这个测试
 *
 * v1.0.39 起 `AvatarType` 只剩 `'real' | 'none'`：VRM / Live2D 渲染器、stub 组件
 * 与随包分发的 Live2D Cubism Core（专有许可）全部删除（ADR-023 +
 * docs/plans/v1/v1.0.39/）。但**老用户的库和会话文件里仍是 `'vrm'` / `'live2d'`**
 * —— 这是持久化数据，删不掉也不该删。
 *
 * ⇒ 硬要求：读到历史值时**安全降级**（→ `'none'`），不崩溃、不白屏、不把历史值
 * 再写回库。本测试锁住这条路径：
 *  1. `normalizeAvatarType()` 的口径（唯一降级实现）；
 *  2. `fetchEmployees` 读库边界把历史值收敛成 `'none'`；
 *  3. `updateEmployee` 写库边界不把历史值复活；
 *  4. `createSession` 继承老会话时不把历史值写进新会话。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { normalizeAvatarType, DEFAULT_AVATAR_TYPE, AVATAR_TYPES } from '@clawdao/shared-types';

const mockInvoke = vi.hoisted(() => vi.fn());
vi.mock('../../services/tauri', () => ({ invoke: mockInvoke }));
// employee.slice 在 thunk 里动态 import 记忆同步（避免 store 初始化期循环依赖）
vi.mock('../../services/memory/autoSync', () => ({
  syncEmployee: vi.fn(async () => undefined),
  syncEmployeeRemoved: vi.fn(async () => undefined),
}));

import employeeReducer, { fetchEmployees, updateEmployee } from '../slices/employee.slice';
import sessionReducer, { createSession } from '../sessionSlice';

function makeEmployee(overrides: Record<string, unknown> = {}) {
  return {
    id: 'emp-1',
    name: 'Lisa',
    role: 'member',
    orgId: 'org-1',
    status: 'ready',
    avatarType: 'none',
    capabilities: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeEmployeeStore() {
  return configureStore({
    reducer: { employee: employeeReducer },
    middleware: (getDefault) => getDefault({ serializableCheck: false }),
  });
}

beforeEach(() => {
  mockInvoke.mockReset();
});

describe('normalizeAvatarType —— 形象类型的唯一降级口径', () => {
  it('保留当前可渲染的类型', () => {
    expect(normalizeAvatarType('real')).toBe('real');
    expect(normalizeAvatarType('none')).toBe('none');
    // v1.0.40 —— 图片形象（2D 照片）是当前真的能渲染的类型
    expect(normalizeAvatarType('image')).toBe('image');
  });

  it('把已废弃的 vrm / live2d 降级为默认值 none（而不是崩溃或白屏）', () => {
    expect(normalizeAvatarType('vrm')).toBe(DEFAULT_AVATAR_TYPE);
    expect(normalizeAvatarType('live2d')).toBe(DEFAULT_AVATAR_TYPE);
    expect(DEFAULT_AVATAR_TYPE).toBe('none');
  });

  it('null / undefined / 未知字符串 / 非字符串都降级为默认值', () => {
    for (const raw of [null, undefined, '', 'VRM', 'Live2D', '三次元', 0, 1, {}, []]) {
      expect(normalizeAvatarType(raw)).toBe(DEFAULT_AVATAR_TYPE);
    }
  });

  it('AVATAR_TYPES 只声明当前真的能渲染的类型（历史值不在其中）', () => {
    // v1.0.40 新增 'image'（图片形象）
    expect([...AVATAR_TYPES]).toEqual(['none', 'real', 'image']);
    expect(AVATAR_TYPES).not.toContain('vrm' as never);
    expect(AVATAR_TYPES).not.toContain('live2d' as never);
  });
});

describe('employee slice —— 读库 / 写库边界都收敛历史形象类型', () => {
  it('fetchEmployees 把库里的 vrm / live2d 收敛成 none，real 原样保留', async () => {
    mockInvoke.mockResolvedValueOnce([
      makeEmployee({ id: 'a', avatarType: 'vrm' }),
      makeEmployee({ id: 'b', avatarType: 'live2d' }),
      makeEmployee({ id: 'c', avatarType: 'real' }),
      makeEmployee({ id: 'd', avatarType: 'none' }),
    ]);

    const store = makeEmployeeStore();
    await store.dispatch(fetchEmployees('org-1'));

    const items = store.getState().employee.items;
    expect(items.map((e) => e.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(items.map((e) => e.avatarType)).toEqual(['none', 'none', 'real', 'none']);
  });

  it('updateEmployee 不把历史值写回库（写入前收敛）', async () => {
    mockInvoke.mockResolvedValueOnce(makeEmployee({ id: 'a', avatarType: 'none' }));

    const store = makeEmployeeStore();
    await store.dispatch(
      // 老 UI / 老员工包可能仍把历史值带上来
      updateEmployee({ id: 'a', avatarType: 'live2d' } as never),
    );

    const [, args] = mockInvoke.mock.calls[0];
    expect(mockInvoke.mock.calls[0][0]).toBe('employee_update');
    expect(args.input.avatarType).toBe('none');
  });
});

describe('session slice —— 老会话的形象类型不会污染新会话', () => {
  it('createSession 把继承来的 live2d 收敛成 none', async () => {
    const store = configureStore({
      reducer: { session: sessionReducer },
      middleware: (getDefault) => getDefault({ serializableCheck: false }),
    });

    await store.dispatch(
      createSession({
        title: 's',
        agentIds: ['emp-1'],
        characterId: 'emp-1',
        avatarType: 'live2d',
        avatarModelUrl: '/legacy/model3.json',
      } as never),
    );

    const session = store.getState().session.sessions[0];
    expect(session.avatarType).toBe('none');
  });
});
