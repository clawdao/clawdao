/**
 * Master-switch rollback snapshot durability.
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ9.
 *
 * The bug this pins: the rollback snapshot (each employee's original
 * model binding + the previously-active LLM) originally travelled only in
 * the Redux action payload. A user who enabled the switch, restarted the
 * app, and then turned it back off would have found every employee's
 * original binding **permanently gone** — there was nothing left to
 * restore from. That is silent loss of user configuration.
 *
 * The fix persists the snapshot to `clawdao.officialGatewaySnapshot.v1`.
 * These tests simulate the restart by building a BRAND NEW store (fresh
 * reducers, so no in-memory state survives) against the same localStore
 * mock — i.e. only what was written to disk can come back.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));

// A real in-memory stand-in for store.bin, so "restart" can be simulated
// by constructing a fresh store while the storage contents persist.
const storeBin = new Map<string, any>();
vi.mock('../../services/store', () => ({
  localStore: {
    getItem: vi.fn(async (k: string) => (storeBin.has(k) ? JSON.parse(storeBin.get(k)) : null)),
    setItem: vi.fn(async (k: string, v: any) => { storeBin.set(k, JSON.stringify(v)); }),
    removeItem: vi.fn(async (k: string) => { storeBin.delete(k); }),
  },
}));


// ⭐ plan 065 Δ166.2 —— 凭证闸门。局部 mock（保留其余真实导出），
//   因为总开关「开」之前必须先确认有凭证（ADR-045：凭证只有一套保管方式）。
let mockSessionToken = 'session-token';
vi.mock('../../services/accountBridge', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getDdnHubSessionToken: vi.fn(async () => mockSessionToken) };
});

import modelReducer from '../modelSlice';
import employeeReducer from '../slices/employee.slice';
import { setOfficialGatewayEnabled, ensureOfficialGatewayEntry } from '../officialGatewayThunks';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm';
import type { Employee } from '@clawdao/shared-types';

const OFFICIAL = OFFICIAL_GATEWAY_ENTRY_ID;
const SNAPSHOT_KEY = 'clawdao.officialGatewaySnapshot.v1';

function emp(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'e1', name: '员工', role: 'developer', status: 'active',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    ...overrides,
  } as Employee;
}

function makeStore(employees: Employee[] = [], opts: { withEntry?: boolean; activeLlm?: string | null } = {}) {
  const withEntry = opts.withEntry !== false;
  const store = configureStore({
    reducer: { model: modelReducer, employee: employeeReducer },
    preloadedState: {
      model: {
        entries: withEntry ? [{
          id: OFFICIAL,
          name: 'DDN 官方算力',
          type: 'llm',
          category: 'remote',
          enabled: false,
          models: [ 'm' ],
        }] : [],
        activeModelIds: {
          llm: opts.activeLlm === undefined ? 'api-llm-deepseek-1' : opts.activeLlm,
          stt: null, tts: null, vision: null, image: null,
        },
        activeModelByCapability: {},
        validationStatus: {},
      },
      employee: { items: employees, loading: false, error: null, activeEmployeeId: null },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
  return store;
}

beforeEach(() => {
  storeBin.clear();
  vi.clearAllMocks();
  mockSessionToken = 'session-token';
});

describe('master switch snapshot durability', () => {
  it('persists the snapshot to disk when enabling', async () => {
    const store = makeStore([ emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1', modelName: 'deepseek-chat' }) ]);
    await store.dispatch(setOfficialGatewayEnabled(true)).unwrap();

    const raw = storeBin.get(SNAPSHOT_KEY);
    expect(raw).toBeTruthy();
    const snap = JSON.parse(raw);
    expect(snap.previousLlmEntryId).toBe('api-llm-deepseek-1');
    expect(snap.previousEmployees.e1.modelProvider).toBe('api-llm-deepseek-1');
    expect(snap.previousEmployees.e1.modelName).toBe('deepseek-chat');
  });

  it('⚠️ restores the original bindings AFTER a restart (the bug being pinned)', async () => {
    // Session 1: user has their own provider, enables the switch.
    const first = makeStore([
      emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1', modelName: 'deepseek-chat' }),
      emp({ id: 'e2', modelProvider: 'api-llm-minimax-1', modelName: 'MiniMax-M3' }),
    ]);
    await first.dispatch(setOfficialGatewayEnabled(true)).unwrap();

    // Everything moves.
    const on = first.getState() as any;
    expect(on.model.activeModelIds.llm).toBe(OFFICIAL);
    expect(on.employee.items.every((e: any) => e.modelProvider === OFFICIAL)).toBe(true);

    // ── "Restart": a brand-new store. Only store.bin survives. ──────────
    // The app reloaded with the switch still ON: entry enabled, employees
    // carrying the gateway binding, active LLM = gateway.
    const restarted = configureStore({
      reducer: { model: modelReducer, employee: employeeReducer },
      preloadedState: {
        model: {
          entries: [{
            id: OFFICIAL, name: 'DDN 官方算力', type: 'llm',
            category: 'remote', enabled: true, models: [ 'm' ],
          }],
          activeModelIds: { llm: OFFICIAL, stt: null, tts: null, vision: null, image: null },
          activeModelByCapability: {},
          validationStatus: {},
        },
        employee: {
          items: [
            emp({ id: 'e1', modelProvider: OFFICIAL }),
            emp({ id: 'e2', modelProvider: OFFICIAL }),
          ],
          loading: false, error: null, activeEmployeeId: null,
        },
      } as any,
      middleware: (gDM) => gDM({ serializableCheck: false }),
    });

    // User now turns the switch back off.
    await restarted.dispatch(setOfficialGatewayEnabled(false)).unwrap();

    const off = restarted.getState() as any;
    expect(off.model.activeModelIds.llm).toBe('api-llm-deepseek-1');
    expect(off.employee.items.find((e: any) => e.id === 'e1').modelProvider).toBe('api-llm-deepseek-1');
    expect(off.employee.items.find((e: any) => e.id === 'e1').modelName).toBe('deepseek-chat');
    expect(off.employee.items.find((e: any) => e.id === 'e2').modelProvider).toBe('api-llm-minimax-1');
    expect(off.employee.items.find((e: any) => e.id === 'e2').modelName).toBe('MiniMax-M3');
  });

  it('clears the snapshot only after a successful disable', async () => {
    const store = makeStore([ emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1' }) ]);
    await store.dispatch(setOfficialGatewayEnabled(true)).unwrap();
    expect(storeBin.has(SNAPSHOT_KEY)).toBe(true);

    await store.dispatch(setOfficialGatewayEnabled(false)).unwrap();
    expect(storeBin.has(SNAPSHOT_KEY)).toBe(false);
  });

  it('keeps the snapshot intact when enabling fails (entry missing)', async () => {
    // No gateway entry in the store → enabling must reject.
    const store = makeStore([ emp({ id: 'e1' }) ], { withEntry: false });

    await expect(store.dispatch(setOfficialGatewayEnabled(true)).unwrap()).rejects.toThrow();
    // A failed enable must not leave a bogus snapshot behind that a later
    // disable would "restore" from.
    expect(storeBin.has(SNAPSHOT_KEY)).toBe(false);
  });

  it('degrades honestly when disabling with no stored snapshot', async () => {
    const store = makeStore([ emp({ id: 'e1', modelProvider: 'api-llm-minimax-1' }) ]);
    // User never enabled the switch in this install.
    await store.dispatch(setOfficialGatewayEnabled(false)).unwrap();

    const off = store.getState() as any;
    // LLM selection resets to "no explicit selection" …
    expect(off.model.activeModelIds.llm).toBeNull();
    // … but we do NOT invent a previous binding for an employee we never
    // touched. Its binding must survive the no-op disable.
    expect(off.employee.items[ 0 ].modelProvider).toBe('api-llm-minimax-1');
  });

  it('rejects enabling when the gateway entry has not been initialized', async () => {
    const store = makeStore([], { withEntry: false });
    await expect(store.dispatch(setOfficialGatewayEnabled(true)).unwrap()).rejects.toThrow(/初始化/);
  });

  it('ensureOfficialGatewayEntry seeds a DISABLED entry (never auto-spends)', async () => {
    const store = makeStore([], { withEntry: false });
    const result = await store.dispatch(ensureOfficialGatewayEntry()).unwrap();
    expect(result.created).toBe(true);

    const entry = (store.getState() as any).model.entries.find((e: any) => e.id === OFFICIAL);
    expect(entry).toBeTruthy();
    // Seeded off: merely existing must not start spending platform quota.
    expect(entry.enabled).toBe(false);
  });
});

/**
 * plan 065 Δ166.2 —— 「开」必须先有凭证；「关」**不**受这道闸门约束。
 *
 * ── 为什么这道闸必须落在 thunk，而不是只落在 UI 上 ────────────────────────
 *   总开关的复选框本来就有 `disabled={!ready || busy || !loggedIn}`
 *   （`OfficialGatewaySwitch.tsx:137`），看起来「没登录开不了」已经成立。
 *   Δ166 修完之后，**模型管理页的「设为默认」也成了一个入口**，
 *   而它不经过那个复选框 ⇒ 只把闸门留在 UI 上，就等于新增了一条
 *   「无凭证也能把所有员工切到网关」的路径，而网关此时认不出任何人。
 *
 *   ⇒ 闸门属于**机制**，不属于某个控件。thunk 里已经有同款先例：
 *   「官方算力尚未初始化，请稍后重试」也是在 thunk 里拒绝，
 *   注释写的就是「keeps the UI's error path honest」。
 *
 * ── ⭐⭐ 为什么「关」的方向**刻意不设闸** ─────────────────────────────────
 *   闸门若两向都设：用户登出后想把开关关掉 → 被拒 ⇒ 员工**永远**绑在
 *   官方算力上，而那一条目已被同一次调用置为 disabled
 *   ⇒ 解析器四步全跳过 ⇒ 员工回落到 `activeModelIds.llm`，
 *   而员工详情页照着绑定显示「DDN 官方算力」
 *   ⇒ **正是 Δ163 那条悬空绑定，在另一条路上被复现**。
 *   恢复绑定永远不该要求你**先证明你还能用**那个东西。
 */
describe('Δ166.2 凭证闸门：开要凭证，关不要', () => {
  it('⚠️ 无凭证时开启必须拒绝，且**一个状态都不许改**', async () => {
    mockSessionToken = '';
    const store = makeStore([ emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1', modelName: 'deepseek-chat' }) ]);
    const before = JSON.parse(JSON.stringify((store.getState() as any)));

    await expect(store.dispatch(setOfficialGatewayEnabled(true)).unwrap()).rejects.toThrow();

    const after = (store.getState() as any);
    expect(after.model.activeModelIds.llm, 'LLM 选择被改了 —— 拒绝必须发生在任何 dispatch 之前')
      .toBe(before.model.activeModelIds.llm);
    expect(after.employee.items[0].modelProvider, '员工绑定被改了').toBe('api-llm-deepseek-1');
    expect(after.employee.items[0].modelName, '员工的 modelName 被清了').toBe('deepseek-chat');
    // 条目也必须仍是 disabled：把它打开会让解析器认这条「用不了」的条目。
    expect(after.model.entries.find((e: any) => e.id === OFFICIAL).enabled).toBe(false);
    expect(storeBin.has(SNAPSHOT_KEY), '失败的开启留下了快照，之后的关闭会拿它「恢复」出假状态').toBe(false);
  });

  it('反向：有凭证时必须成功（别把闸门写成恒拒绝）', async () => {
    mockSessionToken = 'session-token';
    const store = makeStore([ emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1' }) ]);

    await expect(store.dispatch(setOfficialGatewayEnabled(true)).unwrap()).resolves.toBeTruthy();

    const on = (store.getState() as any);
    expect(on.model.activeModelIds.llm).toBe(OFFICIAL);
    expect(on.employee.items[0].modelProvider).toBe(OFFICIAL);
    expect(storeBin.has(SNAPSHOT_KEY)).toBe(true);
  });

  it('⭐ 关闭方向**不受**凭证闸门约束（登出后也要能把绑定恢复回来）', async () => {
    // 完整走一遍：开 → 用户登出（凭证没了）→ 关
    const store = makeStore([ emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1', modelName: 'deepseek-chat' }) ]);
    await store.dispatch(setOfficialGatewayEnabled(true)).unwrap();
    expect((store.getState() as any).employee.items[0].modelProvider).toBe(OFFICIAL);

    // 用户登出 / token 过期 —— 此刻凭证读回来是空的。
    mockSessionToken = '';

    await expect(store.dispatch(setOfficialGatewayEnabled(false)).unwrap()).resolves.toBeTruthy();

    const off = (store.getState() as any);
    expect(off.employee.items[0].modelProvider, '登出后关不掉 ⇒ 员工永远绑在已禁用的官方算力上'
      + '（= Δ163 那条悬空绑定在另一条路上被复现）').toBe('api-llm-deepseek-1');
    expect(off.employee.items[0].modelName).toBe('deepseek-chat');
    expect(off.model.activeModelIds.llm).toBe('api-llm-deepseek-1');
    // 不变式：关完之后**没有任何**员工还绑着已禁用的官方算力。
    const official = off.model.entries.find((e: any) => e.id === OFFICIAL);
    expect(official.enabled, '关闭必须把条目置为 disabled').toBe(false);
    expect(off.employee.items.filter((e: any) => e.modelProvider === OFFICIAL).length,
      '有员工仍绑在一个已禁用的条目上 ⇒ 解析器会跳过它，界面却显示「DDN 官方算力」').toBe(0);
  });
});
