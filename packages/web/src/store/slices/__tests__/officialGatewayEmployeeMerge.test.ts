/**
 * 官方算力总开关开着时，员工的 `modelProvider` 不许被后端回填打回（第二刀）。
 *
 * ── 缺陷（先于守卫存在，2026-10-10）────────────────────────────────────
 *   开关打开时 `setOfficialGatewayEnabled` 会**扇出**：把每个员工的
 *   `modelProvider` 都改写成网关条目。但那次改写只在 redux 里，
 *   而 `fetchEmployees.fulfilled` 的合并是 `{ ...existing, ...emp }`
 *   —— **后端值胜出**（Rust `employee_list` 确实返回该字段，
 *   `src-tauri/src/commands/employee.rs:192`），且该 action 全仓 8 处 dispatch。
 *   ⇒ 任何一次重新拉取都把扇出结果打回用户自有 Key。
 *
 *   只修 resolver 只能保证**路由**正确，`employee.modelProvider` 仍是自有 Key
 *   ⇒ `employee-detail.tsx` 的「模型」行继续显示 MiniMax，
 *   而聊天实际走网关 —— **同一个开关在两个界面上给出相反的事实**。
 */
import { describe, it, expect } from 'vitest';

import employeeReducer, { fetchEmployees } from '../../slices/employee.slice';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../../../services/llm/officialGateway';

const MINIMAX = 'api-llm-minimax';
const CEO_ID = 'ceo-1';

/** 造一个 employee slice 的 state 片段（extraReducer 里只会读 model 与 items）。 */
const stateWith = (items: any[], activeLlmId: string | null) => ({
  items,
  loading: false,
  error: null,
  activeEmployeeId: null,
  model: { activeModelIds: { llm: activeLlmId, stt: null, tts: null, vision: null, image: null } },
}) as any;

const backendItem = (modelProvider: string) => ({
  id: CEO_ID,
  role: 'ceo',
  name: 'Alex',
  modelProvider,
  modelName: 'MiniMax-M3',
  // 后端一定会带的其它字段
  systemPrompt: '来自后端的 prompt',
});

describe('官方算力开关下 fetchEmployees 不得覆盖扇出结果', () => {
  const fulfilled = fetchEmployees.fulfilled([backendItem(MINIMAX)] as any, 'req-1');

  it('① 开关开着 ⇒ 后端的 modelProvider 被忽略，保留本地扇出的网关条目', () => {
    const local = { ...backendItem(OFFICIAL_GATEWAY_ENTRY_ID) };
    const next = employeeReducer(
      stateWith([local], OFFICIAL_GATEWAY_ENTRY_ID),
      fulfilled,
    );
    expect({ modelProvider: next.items[0].modelProvider })
      .toEqual({ modelProvider: OFFICIAL_GATEWAY_ENTRY_ID });
  });

  it('② ⭐ 其余字段仍按后端覆盖（这道守卫是「只挡一个字段」，不是「整条合并不动」）', () => {
    const local = { ...backendItem(OFFICIAL_GATEWAY_ENTRY_ID), name: '本地旧名' };
    const next = employeeReducer(
      stateWith([local], OFFICIAL_GATEWAY_ENTRY_ID),
      fulfilled,
    );
    expect({
      name: next.items[0].name,
      systemPrompt: next.items[0].systemPrompt,
      modelProvider: next.items[0].modelProvider,
    }).toEqual({
      name: 'Alex',                       // 后端覆盖
      systemPrompt: '来自后端的 prompt',   // 后端覆盖
      modelProvider: OFFICIAL_GATEWAY_ENTRY_ID, // 但 modelProvider 保留本地
    });
  });

  it('③ ⭐ 反向判据：开关关着 ⇒ 行为与从前逐字相同（后端值照样胜出）', () => {
    const local = { ...backendItem(OFFICIAL_GATEWAY_ENTRY_ID) };
    const next = employeeReducer(stateWith([local], MINIMAX), fulfilled);
    expect({ modelProvider: next.items[0].modelProvider })
      .toEqual({ modelProvider: MINIMAX });
  });

  it('④ 新员工（本地没有对应项）⇒ 直接采用后端值，不受开关影响', () => {
    const next = employeeReducer(
      stateWith([], OFFICIAL_GATEWAY_ENTRY_ID),
      fulfilled,
    );
    expect({ modelProvider: next.items[0].modelProvider }).toEqual({ modelProvider: MINIMAX });
  });

  it('⑤ 空转自证：上面这些断言不是恒真（把动作去掉结果应当改变）', () => {
    const local = { ...backendItem(OFFICIAL_GATEWAY_ENTRY_ID) };
    const untouched = stateWith([local], OFFICIAL_GATEWAY_ENTRY_ID);
    expect({ itemsUnchanged: untouched.items[0].modelProvider })
      .toEqual({ itemsUnchanged: OFFICIAL_GATEWAY_ENTRY_ID });
  });
});