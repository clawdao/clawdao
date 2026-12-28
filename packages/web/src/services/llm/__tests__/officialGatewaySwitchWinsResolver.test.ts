/**
 * 官方算力总开关必须在 resolver 里**优先于** CEO / 员工的 per-employee 绑定。
 *
 * ── 缺陷（先于守卫存在，2026-10-10 实测）────────────────────────────────
 *   开关打开后：`employee.slice` 把每个员工的 `modelProvider` 改写成网关条目，
 *   `modelSlice` 把 `activeModelIds.llm` 指向网关条目。
 *   但 `fetchEmployees.fulfilled` 的合并是 `{ ...existing, ...emp }` ——
 *   **后端返回的 `modelProvider` 覆盖本地值**（Rust `employee_list` 确实返回，
 *   `src-tauri/src/commands/employee.rs:192`），而 fetchEmployees 全仓 8 处 dispatch。
 *   ⇒ 任何一次重新拉取都把员工绑定打回自有 Key；而 resolver 的 Step 1 是
 *     **CEO 优先于 activeModelIds** ⇒ 连 activeModelIds 指对了也解析不到网关。
 *
 *   症状：模型管理页显示「已开启」，聊天页头部却是「MiniMax (CN)」，
 *   服务端 `entitlement_consumptions` 一行不增（烧的是用户自己的 Key）。
 *
 * ── 为什么修在 resolver 而不是「别让 fetchEmployees 覆盖」─────────────────
 *   fetchEmployees 是通用拉取，不该知道网关这件业务事；而且**任何**其它写
 *   `modelProvider` 的路径（updateEmployee / 导入模板 / 建员工）都会再次打回。
 *   resolver 是所有 LLM 调用点的唯一收口，在这里裁决 = 一次改动覆盖全部路径。
 */
import { describe, it, expect } from 'vitest';
import { resolveModelConfig } from '../resolver';
import type { ModelEntry } from '../catalog';
import type { ModelState } from '../../../store/modelSlice';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../officialGateway';

const gatewayEntry: ModelEntry = {
  id: OFFICIAL_GATEWAY_ENTRY_ID,
  name: 'DDN 官方算力',
  type: 'llm',
  category: 'cloud',
  enabled: true,
  models: ['deepseek-flash', 'deepseek-v4-pro'],
  defaultModel: 'deepseek-flash',
  apiKey: '',
  baseUrl: '',
} as unknown as ModelEntry;

const ownEntry = (id: string, name: string): ModelEntry => ({
  id,
  name,
  type: 'llm',
  category: 'cloud',
  enabled: true,
  models: ['MiniMax-M3'],
  defaultModel: 'MiniMax-M3',
  apiKey: 'sk-user',
  baseUrl: 'https://api.minimax.com/anthropic',
} as unknown as ModelEntry);

const minimax = ownEntry('api-llm-minimax', 'MiniMax (CN)');

const modelState = (activeLlm: string | null): ModelState => ({
  entries: [minimax, gatewayEntry],
  activeModelIds: { llm: activeLlm, stt: null, tts: null, vision: null, image: null },
  activeModelByCapability: {},
  validationStatus: {},
});

describe('官方算力总开关 vs per-employee 绑定', () => {
  it('① 开关开启（activeModelIds 指向网关）⇒ 即使 CEO 绑着自有 Key 也必须走网关', () => {
    const ceo = { id: 'ceo-1', role: 'ceo', modelProvider: minimax.id, modelName: 'MiniMax-M3' };
    const r = resolveModelConfig('llm', {
      ceo: ceo as never,
      employees: [ceo as never],
      modelState: modelState(OFFICIAL_GATEWAY_ENTRY_ID),
    });
    expect({ entryId: r?.entry.id, model: r?.model }).toEqual({
      entryId: OFFICIAL_GATEWAY_ENTRY_ID,
      model: 'deepseek-flash',
    });
  });

  it('② ⭐ 承重：CEO + 所有员工都绑自有 Key（= fetchEmployees 打回后的真实状态）', () => {
    // 这就是复现缺陷的那一帧：开关开着，但每个人都被拉回了 minimax。
    const employees = [
      { id: 'ceo-1', role: 'ceo', modelProvider: minimax.id },
      { id: 'emp-1', role: 'member', modelProvider: minimax.id },
      { id: 'emp-2', role: 'member', modelProvider: minimax.id },
    ] as never[];
    const r = resolveModelConfig('llm', {
      ceo: employees[0] as never,
      employees,
      modelState: modelState(OFFICIAL_GATEWAY_ENTRY_ID),
    });
    expect({ entryId: r?.entry.id }).toEqual({ entryId: OFFICIAL_GATEWAY_ENTRY_ID });
  });

  it('③ 开关关闭（activeModelIds 指向自有条目）⇒ 行为不变，仍由 CEO 优先', () => {
    // ⚠️ 反向判据：修法不能变成「activeModelIds 说了算」——
    // 那会改掉关闭状态下 CEO/员工绑定的既有语义。
    const ceo = { id: 'ceo-1', role: 'ceo', modelProvider: minimax.id, modelName: 'MiniMax-M3' };
    const r = resolveModelConfig('llm', {
      ceo: ceo as never,
      employees: [ceo as never],
      modelState: modelState(minimax.id),
    });
    expect({ entryId: r?.entry.id }).toEqual({ entryId: minimax.id });
  });

  it('④ activeModelIds 为空 ⇒ 完全走原 4 步链', () => {
    const r = resolveModelConfig('llm', { ceo: null, employees: [], modelState: modelState(null) });
    expect({ entryId: r?.entry.id }).toEqual({ entryId: minimax.id });
  });

  it('⑤ ⭐⭐ 网关条目 enabled=false **也必须**接管（第一版就栽在这里）', () => {
    // 这不是假想：本机 store.bin 的实测快照就是
    //   api-llm-ddn-official  enabled=False
    //   clawdao.activeModels.v1.llm = "api-llm-ddn-official"
    // 而开关的「已开启」读的正是 activeModelIds ⇒ 条目 enabled 与开关显示
    // 长期矛盾。第一版把第 0 步挂在 matchesType()（含 e.enabled）上，
    // 于是它**静默不触发**，聊天照旧走 CEO → MiniMax，而界面显示已开启。
    //
    // 判据只能是 `activeModelIds.llm === OFFICIAL_GATEWAY_ENTRY_ID`
    // —— 与 OfficialGatewaySwitch 逐字同源。
    const disabled = { ...gatewayEntry, enabled: false } as ModelEntry;
    const ceo = { id: 'ceo-1', role: 'ceo', modelProvider: minimax.id } as never;
    const r = resolveModelConfig('llm', {
      ceo,
      employees: [ceo],
      modelState: {
        entries: [minimax, disabled],
        activeModelIds: { llm: OFFICIAL_GATEWAY_ENTRY_ID, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
    });
    expect({ entryId: r?.entry.id }).toEqual({ entryId: OFFICIAL_GATEWAY_ENTRY_ID });
  });

  it('⑤b 网关条目压根不在 entries 里 ⇒ 不接管（回落到原链，不凭空造条目）', () => {
    const ceo = { id: 'ceo-1', role: 'ceo', modelProvider: minimax.id } as never;
    const r = resolveModelConfig('llm', {
      ceo,
      employees: [ceo],
      modelState: {
        entries: [minimax], // 目录同步从未成功 ⇒ 条目不存在
        activeModelIds: { llm: OFFICIAL_GATEWAY_ENTRY_ID, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
    });
    expect({ entryId: r?.entry.id }).toEqual({ entryId: minimax.id });
  });

  it('⑥ 只对 llm 生效：vision 解析不受开关影响', () => {
    const visionEntry = { ...minimax, id: 'api-vision-x', type: 'vision' } as ModelEntry;
    const r = resolveModelConfig('vision', {
      ceo: null,
      employees: [],
      modelState: {
        entries: [visionEntry, gatewayEntry],
        activeModelIds: { llm: OFFICIAL_GATEWAY_ENTRY_ID, stt: null, tts: null, vision: null, image: null },
        activeModelByCapability: {},
        validationStatus: {},
      },
    });
    expect({ entryId: r?.entry.id }).toEqual({ entryId: visionEntry.id });
  });
});