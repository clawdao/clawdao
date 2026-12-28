/**
 * Official-gateway master switch — atomicity tests.
 *
 * Planning: clawdao docs/plans/v1/v1.0.32/065-official-llm-gateway-and-token-billing.md
 *   §0.0 Δ9 (E-3 「全部使用官方算力」).
 *
 * The property under test is the whole reason this action exists:
 * `modelSlice.activeModelIds.llm` and every `employee.modelProvider` must
 * move in ONE dispatch. If they were separate dispatches, a re-render
 * landing between them would show the CEO on the official gateway while
 * employees still ran on the user's own key — a half-applied switch with
 * no error anywhere.
 *
 * These tests build a real store with both real reducers, so they exercise
 * the actual cross-slice wiring rather than a mock of it.
 */
import { describe, it, expect, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';

vi.mock('../../services/tauri', () => ({ invoke: vi.fn() }));
vi.mock('../../services/store', () => ({
  localStore: { get: vi.fn(() => null), set: vi.fn() },
}));

import modelReducer, { setActiveModel, updateModel, addModel } from '../modelSlice';
import employeeReducer, { addEmployee, setEmployees } from '../slices/employee.slice';
import { setOfficialGatewayMode } from '../officialGatewayMode';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../services/llm';
import type { Employee } from '@clawdao/shared-types';
import type { ModelEntry } from '../../services/llm';
import { syncOfficialGatewayEntry } from '../../services/llm';

const OFFICIAL_ID = OFFICIAL_GATEWAY_ENTRY_ID;

function officialEntry(): ModelEntry {
  return {
    id: OFFICIAL_ID,
    name: 'DDN 官方算力',
    type: 'llm',
    category: 'remote',
    api: 'openai-completions',
    providerId: 'ddn-official',
    baseUrl: 'https://x.test',
    models: [ 'ddn-chat-pro' ],
    defaultModel: 'ddn-chat-pro',
    enabled: true,
    isSystem: true,
  } as ModelEntry;
}

function userEntry(): ModelEntry {
  return {
    id: 'api-llm-deepseek-1',
    name: 'DeepSeek',
    type: 'llm',
    category: 'api',
    models: [ 'deepseek-chat' ],
    defaultModel: 'deepseek-chat',
    enabled: true,
  } as ModelEntry;
}

function emp(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'emp-1',
    name: '员工',
    role: 'developer',
    status: 'active',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  } as Employee;
}

function makeStore(employees: Employee[], activeLlm: string | null = 'api-llm-deepseek-1') {
  return configureStore({
    reducer: { model: modelReducer, employee: employeeReducer },
    preloadedState: {
      model: {
        entries: [ officialEntry(), userEntry() ],
        activeModelIds: { llm: activeLlm, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
      employee: {
        items: employees,
        loading: false,
        error: null,
        activeEmployeeId: null,
      },
    } as any,
    middleware: (gDM) => gDM({ serializableCheck: false }),
  });
}

describe('setOfficialGatewayMode — enable', () => {
  it('moves the LLM selection AND every employee binding in one dispatch', () => {
    const store = makeStore([
      emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1', modelName: 'deepseek-chat' }),
      emp({ id: 'e2', modelProvider: 'api-llm-deepseek-1' }),
    ]);

    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: {
        e1: { modelProvider: 'api-llm-deepseek-1', modelName: 'deepseek-chat' },
        e2: { modelProvider: 'api-llm-deepseek-1' },
      },
    }));

    const state = store.getState() as any;
    // Half 1
    expect(state.model.activeModelIds.llm).toBe(OFFICIAL_ID);
    // Half 2 — and every employee, not just the first
    expect(state.employee.items).toHaveLength(2);
    for (const e of state.employee.items) {
      expect(e.modelProvider).toBe(OFFICIAL_ID);
    }
  });

  it('clears the pinned modelName — a stale name does not exist on the gateway', () => {
    const store = makeStore([ emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1', modelName: 'deepseek-chat' }) ]);

    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: null,
      previousEmployees: {},
    }));

    const e = (store.getState() as any).employee.items[ 0 ];
    expect(e.modelProvider).toBe(OFFICIAL_ID);
    expect(e.modelName).toBeUndefined();
  });

  it('⚠️ never leaves a half-applied state: both halves change in the SAME action', () => {
    // A subscription-driven observer sees one committed state, not two.
    const store = makeStore([ emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1' }) ]);

    const observed: Array<{ llm: string | null; emp: string | undefined }> = [];
    store.subscribe(() => {
      const s = store.getState() as any;
      observed.push({
        llm: s.model.activeModelIds.llm,
        emp: s.employee.items[ 0 ]?.modelProvider,
      });
    });

    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: {},
    }));

    expect(observed).toHaveLength(1);
    expect(observed[ 0 ].llm).toBe(OFFICIAL_ID);
    expect(observed[ 0 ].emp).toBe(OFFICIAL_ID);
  });
});

describe('setOfficialGatewayMode — disable (restore)', () => {
  it('restores the exact previous LLM entry and per-employee bindings', () => {
    const store = makeStore([ emp({ id: 'e1' }) ]);

    const previousEmployees = {
      e1: { modelProvider: 'api-llm-deepseek-1', modelName: 'deepseek-chat' },
      e2: { modelProvider: 'api-llm-minimax-1', modelName: 'MiniMax-M3' },
    };

    // On
    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees,
    }));
    // Off
    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: false,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees,
    }));

    const state = store.getState() as any;
    expect(state.model.activeModelIds.llm).toBe('api-llm-deepseek-1');
    expect(state.employee.items[ 0 ].modelProvider).toBe('api-llm-deepseek-1');
    expect(state.employee.items[ 0 ].modelName).toBe('deepseek-chat');
  });

  it('restores "no explicit selection" faithfully (previousLlmEntryId = null)', () => {
    const store = makeStore([ emp({ id: 'e1' }) ], null);

    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: null,
      previousEmployees: {},
    }));
    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: false,
      previousLlmEntryId: null,
      previousEmployees: {},
    }));

    expect((store.getState() as any).model.activeModelIds.llm).toBeNull();
  });

  it('leaves an employee untouched when the snapshot has no entry for it', () => {
    // A new employee added while the switch was on has nothing to restore;
    // forcing a default would silently re-point it at a stale provider.
    const store = makeStore([ emp({ id: 'new-emp', modelProvider: 'api-llm-minimax-1' }) ]);

    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: false,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: { 'someone-else': { modelProvider: 'x' } },
    }));

    expect((store.getState() as any).employee.items[ 0 ].modelProvider).toBe('api-llm-minimax-1');
  });

  it('deletes the key entirely when the employee had no binding before', () => {
    const store = makeStore([ emp({ id: 'e1' }) ]);

    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: null,
      previousEmployees: { e1: {} },
    }));
    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: false,
      previousLlmEntryId: null,
      previousEmployees: { e1: {} },
    }));

    const e = (store.getState() as any).employee.items[ 0 ];
    expect('modelProvider' in e).toBe(false);
    expect('modelName' in e).toBe(false);
  });

  it('round trip is lossless', () => {
    const store = makeStore([
      emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1', modelName: 'deepseek-chat' }),
      emp({ id: 'e2' }),
    ]);
    const before = JSON.parse(JSON.stringify((store.getState() as any).employee.items));
    const beforeLlm = (store.getState() as any).model.activeModelIds.llm;

    const payload = {
      entryId: OFFICIAL_ID,
      previousLlmEntryId: beforeLlm,
      previousEmployees: Object.fromEntries(
        before.map((e: any) => [ e.id, { modelProvider: e.modelProvider, modelName: e.modelName } ]),
      ),
    };

    store.dispatch(setOfficialGatewayMode({ ...payload, enabled: true }));
    store.dispatch(setOfficialGatewayMode({ ...payload, enabled: false }));

    const after = (store.getState() as any).employee.items;
    expect((store.getState() as any).model.activeModelIds.llm).toBe(beforeLlm);
    expect(after).toEqual(before);
  });
});

/**
 * Δ163：关掉总开关后，**不允许留下任何指向已禁用条目的绑定**。
 *
 * ── 这一支为什么之前没人测 ────────────────────────────────────────────────
 * 既有那条「leaves an employee untouched when the snapshot has no entry for it」
 * 用的是**第三方**绑定（`'api-llm-minimax-1'`），断言它保持不变 —— **那个行为是对的**。
 * 但它顺带留下了一个心智模型：「开关期间新建的员工，绑的是**它自己的** provider」。
 *
 * 真实存在的另一支是：开关开着期间新建员工，并在编辑器里**选了官方算力**
 * （那是当时最顺手的一个选项）。它不在快照里 ⇒ 关开关时 `previousEmployees[id]`
 * 取不到 ⇒ 旧代码 `continue`，把绑定原样留下。
 *
 * ── 留下会怎样（每一段都查实过，不是推理） ──────────────────────────────
 *   ① 同一个 action 里 `modelSlice` 已把官方算力条目 `enabled` 置为 `false`；
 *   ② 解析器 `resolveModelConfig` 的 `matchesType`（`resolver.ts:125`）**要求
 *      `e.enabled`** ⇒ 这个条目在四步里全部被跳过 ⇒
 *      **员工实际跑在 `activeModelIds.llm` 上**；
 *   ③ 而员工详情页 `employee-detail.tsx:309` 照着 `modelProvider` 显示
 *      「DDN 官方算力」⇒ **界面宣称了一个并不生效的绑定**。
 *
 * ⭐ 对照物就在同一个文件里：**删**条目时（`removeModel`，v1.0.27-pi D）
 *   会清掉指向它的员工绑定；**禁**条目时没有。而总开关走的正是「禁」不是「删」。
 *   ⇒ 这是一条真实存在的不对称，不是「设计上就该留个悬空绑定」。
 */
describe('Δ163 disable：不得留下指向已禁用条目的绑定', () => {
  it('开关期间新建、且绑了官方算力的员工，关开关后绑定必须被清掉', () => {
    const store = makeStore([ emp({ id: 'e1' }) ]);

    // ① 开关打开：全员指向官方算力，并记下快照
    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: { e1: { modelProvider: 'api-llm-deepseek-1' } },
    }));

    // ② 开关**开着**期间新建一个员工，并在编辑器里选了官方算力
    store.dispatch(addEmployee(emp({ id: 'new-emp', modelProvider: OFFICIAL_ID })));
    expect(
      (store.getState() as any).employee.items.find((e: any) => e.id === 'new-emp').modelProvider,
    ).toBe(OFFICIAL_ID);

    // ③ 关开关。快照里只有 e1，**没有** new-emp（它是后来才有的）。
    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: false,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: { e1: { modelProvider: 'api-llm-deepseek-1' } },
    }));

    const after = (store.getState() as any).employee.items.find((e: any) => e.id === 'new-emp');
    expect(
      after.modelProvider,
      '关开关后这个员工仍绑着官方算力，而该条目已被本 action 置为 disabled —— '
      + '解析器会跳过它（`matchesType` 要求 `e.enabled`），员工实际跑在别的模型上，'
      + '而详情页照着这个绑定显示「DDN 官方算力」。'
      + '**界面宣称了一个并不生效的绑定。**'
      + '没有诚实的「之前」可恢复，就该像 `removeModel` 那样清掉，'
      + '让界面回到「未配置」并由解析器按既有回落语义处理',
    ).toBeUndefined();
  });

  it('不变式：关开关后，**没有任何**员工还绑着已禁用的官方算力', () => {
    const store = makeStore([ emp({ id: 'e1' }), emp({ id: 'e2' }) ]);

    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: {
        e1: { modelProvider: 'api-llm-deepseek-1' },
        // e2 在开关打开**之前**就没有任何绑定 ⇒ 快照记成 `{}`
        e2: {},
      },
    }));
    store.dispatch(addEmployee(emp({ id: 'late', modelProvider: OFFICIAL_ID })));

    // 照 thunk 的真实顺序：先 `updateModel` 把条目禁用，**再**发 mode action。
    const cur = (store.getState() as any).model.entries.find((e: any) => e.id === OFFICIAL_ID);
    store.dispatch(updateModel({ ...cur, enabled: false }));
    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: false,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: {
        e1: { modelProvider: 'api-llm-deepseek-1' },
        e2: {},
      },
    }));

    const state = store.getState() as any;
    const official = state.model.entries.find((e: any) => e.id === OFFICIAL_ID);
    // ⚠️⚠️ 这条自检第一次写的时候**是红的**，而红的原因在**夹具**不在被测行为：
    //   `entry.enabled` 根本不是 `setOfficialGatewayMode` 改的 —— 它由 **thunk**
    //   在另一个 dispatch 里改（`officialGatewayThunks.ts:200-202`
    //   的 `dispatch(updateModel({ ...entry, enabled }))`）。
    //   只发 action 的既有测试里，那条 updateModel 压根没发生过 ⇒ 官方算力还是 enabled。
    //   ⇒ 判据：被测代码没动、测试先红且理由指向**测试自己的前提** ⇒ 先怀疑量具。
    //   这里照 thunk 的真实顺序补上那一次 dispatch，而不是把断言删掉。
    expect(official.enabled, '前置自检：官方算力条目此刻应当是 disabled').toBe(false);

    const dangling = state.employee.items.filter(
      (e: any) => e.modelProvider === OFFICIAL_ID && !official.enabled,
    );
    expect(
      dangling.map((e: any) => e.id),
      '关开关后仍绑着已禁用官方算力的员工 —— 这就是那条悬空绑定',
    ).toEqual([]);
  });

  it('反向：绑在**别的**条目上、且不在快照里的员工，不许被牵连', () => {
    // 这条守的是「别把修复做成大扫除」：清绑定只针对**官方算力**这一个条目。
    // 既有那条第三方用例（`leaves an employee untouched…`）守的是同一件事，
    // 这里从「不变式」角度再钉一次，防止将来有人写成「清掉所有无快照的绑定」。
    const store = makeStore([ emp({ id: 'other', modelProvider: 'api-llm-minimax-1' }) ]);

    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: false,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: {},
    }));

    expect(
      (store.getState() as any).employee.items[ 0 ].modelProvider,
      '这条绑定既不是官方算力、又确实指向一个存在且启用的条目 —— 不该被总开关碰',
    ).toBe('api-llm-minimax-1');
  });

  it('⚠️ 快照期间用户**手动改过**的员工模型，关开关时不得被静默覆盖', () => {
    // 与 Δ163 同源、方向相反的一支：Δ163 是「该清的没清」，
    // 这条是「不该写的写了」—— 快照是无条件 restore 的。
    //
    // 真实路径：开关打开 → 员工都被指向官方算力 → 用户在员工编辑器里
    // 把某个员工**手动**改回 DeepSeek（此刻这正是他想做的事）→
    // 关掉总开关 ⇒ 旧代码把该员工**改回快照里的旧值**，用户的选择被吞掉。
    //
    // ⭐ 与 Δ154 同族：那一次是系统提示词被条件判断吃掉了整段，
    // 这一次是快照把用户**显式做过**的动作覆盖掉。
    // 症状都是静默的：界面上看不出任何异常，只是用户的选择不见了。
    const store = makeStore([ emp({ id: 'e1', modelProvider: 'api-llm-deepseek-1' }) ]);

    // 打开开关：e1 被指向官方算力，快照记下它原本是 DeepSeek
    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: { e1: { modelProvider: 'api-llm-deepseek-1' } },
    }));
    expect((store.getState() as any).employee.items[ 0 ].modelProvider).toBe(OFFICIAL_ID);

    // 开关开着期间，用户**手动**把这个员工改成了另一个 provider。
    //
    // ⚠️ 用 `setEmployees` 而**不是** `updateEmployee` thunk：后者要走
    //   `invoke('employee_update')`，而本文件的 `invoke` 是 mock 掉的
    //   （`vi.mock('../../services/tauri')`），thunk 的 fulfilled 会把
    //   `undefined` 写进 items ⇒ 前置自检红，而红的是**夹具**不是被测行为。
    //   本文件其余用例都跑在 reducer 层，这里保持一致：
    //   「用户改过了」这件事，用**状态事实**表达即可。
    store.dispatch(setEmployees([
      emp({ id: 'e1', modelProvider: 'api-llm-minimax-1', modelName: 'minimax-m3' }),
    ]));
    expect(
      (store.getState() as any).employee.items[ 0 ].modelProvider,
      '前置自检：手动改完应当是 minimax',
    ).toBe('api-llm-minimax-1');

    // 关开关
    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: false,
      previousLlmEntryId: 'api-llm-deepseek-1',
      previousEmployees: { e1: { modelProvider: 'api-llm-deepseek-1' } },
    }));

    expect(
      (store.getState() as any).employee.items[ 0 ].modelProvider,
      '用户在开关期间**显式**改过的模型被快照覆盖回旧值了。'
      + 'restore 应当只作用于「**现在仍然指着官方算力**」的员工 —— '
      + '已经被人改过的，说明那是用户后来的决定，比快照新。'
      + '（与 `removeModel` 清理悬空绑定是同一个原则：只收拾**官方算力**这一件事，'
      + ' 不去动别的绑定。）',
    ).toBe('api-llm-minimax-1');
  });
});

describe('setOfficialGatewayMode — scope', () => {
  it('only moves the LLM type, never stt/tts/vision/image', () => {
    const store = makeStore([ emp({ id: 'e1' }) ]);

    store.dispatch(setOfficialGatewayMode({
      entryId: OFFICIAL_ID,
      enabled: true,
      previousLlmEntryId: null,
      previousEmployees: {},
    }));

    const active = (store.getState() as any).model.activeModelIds;
    expect(active.llm).toBe(OFFICIAL_ID);
    // The gateway serves text models only; moving the others would break
    // voice / vision features that it cannot serve.
    expect(active.stt).toBeNull();
    expect(active.tts).toBeNull();
    expect(active.vision).toBeNull();
    expect(active.image).toBeNull();
  });

  it('does not disturb an LLM selection made through the normal picker', () => {
    const store = makeStore([ emp({ id: 'e1' }) ]);

    store.dispatch(setActiveModel({ type: 'llm', entryId: 'api-llm-deepseek-1' }));
    expect((store.getState() as any).model.activeModelIds.llm).toBe('api-llm-deepseek-1');
  });
});

/**
 * plan 065 Δ166.3 —— 官方算力条目**不得**凭空成为激活的 LLM。
 *
 * ── 缺陷（先于守卫存在） ──────────────────────────────────────────────────
 *   本文件体系里有两个函数负责「建出官方算力条目」，而它们对
 *   `enabled` 做了**相反**的决定：
 *     · `ensureOfficialGatewayEntry`（thunk）—— `enabled: false`，
 *       注释原文：「auto-enabling would silently start spending
 *       platform quota on first launch.」
 *     · `syncOfficialGatewayEntry(undefined, models)`（纯函数）——
 *       **`enabled: true`**
 *   而 `addModel` 的自动选中恰好被 `entry.enabled` 挡着：
 *     if (isNewEntry && entry.enabled) {
 *       if (state.activeModelIds[entry.type] == null) { … = entry.id; }
 *     }
 *   ⇒ 危险默认值 + 自动选中 = **一次目录同步就能让总开关凭空显示「已开启」**，
 *     而没有员工扇出、没有快照、用户什么都没点。
 *
 * ── ⚠️ 今天**不可达**，但要记清楚为什么 ────────────────────────────────────
 *   两个调用方都先打底，所以现在走不到那条分支：
 *     · `App.tsx:1531` — `await ensureOfficialGatewayEntry()` 之后才 sync
 *     · `OfficialGatewaySwitch.tsx:90` — 被 `ready`（= 条目已存在）挡住
 *   也就是说：**它靠的是调用顺序，不是靠类型**。
 *   下一个调用方只要忘了先 ensure，这颗雷就炸 ——
 *   而 `ensureOfficialGatewayEntry` 的注释已经把后果写清楚了。
 *
 * ── 修法 ──────────────────────────────────────────────────────────────
 *   把 `syncOfficialGatewayEntry` 的新建分支改成 `enabled: false`，
 *   与 `ensureOfficialGatewayEntry` 对齐。**今天零行为变化**（不可达），
 *   纯粹是拆掉那颗雷。
 */
describe('Δ166.3 官方算力条目不得凭空被激活', () => {
  it('⚠️ 破坏点：syncOfficialGatewayEntry 新建分支的 enabled 必须是 false', () => {
    const seeded = syncOfficialGatewayEntry(undefined, [ 'ddn-chat-pro' ]);
    expect(
      seeded.enabled,
      'syncOfficialGatewayEntry 在「没有既有条目」时建出了 enabled=true 的条目，'
      + '而 addModel 会因 entry.enabled 自动把它选成激活 LLM（当当前没有激活项时）'
      + '⇒ 总开关凭空显示「已开启」，没有员工扇出、没有快照、用户什么都没点。'
      + '与 ensureOfficialGatewayEntry 的 enabled:false 正好相反 —— 两者必须一致。',
    ).toBe(false);
  });

  it('不变式（端到端）：目录同步不能占用激活位', () => {
    // 空 store：既没有条目，也没有任何激活选择 —— 全新用户就是这样。
    let state = modelReducer(undefined as any, { type: '@@init' } as any);
    expect(state.activeModelIds.llm, '前提变了：这个空 store 已经有激活项了').toBeNull();

    const seeded = syncOfficialGatewayEntry(undefined, [ 'ddn-chat-pro' ]);
    state = modelReducer(state, addModel(seeded));

    expect(
      state.activeModelIds.llm,
      '目录同步建出官方算力条目之后，激活的 LLM 被自动占掉了 ⇒ '
      + 'OfficialGatewaySwitch 的 isOn 立刻为真，用户从未点过任何开关',
    ).toBeNull();
    // 条目本身要在（用户之后要能用它），只是不能是激活的。
    expect(state.entries.map((e) => e.id)).toContain(OFFICIAL_ID);
  });

  it('反向：既有条目的 enabled 仍按原样保留（这次修的只是「新建」那一支）', () => {
    const existing = { ...officialEntry(), enabled: true };
    const synced = syncOfficialGatewayEntry(existing, [ 'ddn-chat-pro' ]);
    expect(synced.enabled, '同步目录时把用户已开的条目关掉了 —— 那是另一个缺陷').toBe(true);
  });
});
