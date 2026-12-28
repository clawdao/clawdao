/**
 * employeeLlm.test.ts —— `resolveEmployeeLlm()` 的行为守卫。
 *
 * ⭐ v1.0.33 / fix-37 —— 为「CEO 派工报『员工未配置 LLM 模型』」而建。
 *
 * ── 这组测试守的是什么 ──────────────────────────────────────────────────
 *   事故：员工设置里「LLM 引擎 = 跟随 CEO」「模型 = 跟随引擎默认」
 *   （⇒ 落库时两个字段都空），派工闸门却要求两个字段**同时非空**
 *   ⇒ 默认配置的员工被判成「没配模型」⇒ 任务直接失败。
 *
 *   ⇒ 判据 = 「跟随」必须被解析成**可执行**，而不是「未配置」。
 *
 * ── 量具的能力边界（先读）──────────────────────────────────────────────
 *   本文件只证明**渲染层解析**这一层的行为；它**不**证明 sidecar 真的
 *   跑在那个模型上（那要真机取证）。任务闸门那一层的守卫在
 *   `src/store/slices/__tests__/fix37-employee-llm-default.test.ts`。
 */
import { describe, it, expect } from 'vitest';
import { resolveEmployeeLlm, pickModelForEntry, wireProviderIdOf } from '../employeeLlm';
import type { ModelEntry } from '../catalog';
import type { ModelState } from '../../../store/modelSlice';
import type { Employee } from '@clawdao/shared-types';

function makeEntry(overrides: Partial<ModelEntry> = {}): ModelEntry {
  return {
    id: 'api-llm-minimax-cn-1',
    name: 'MiniMax (CN)',
    providerId: 'minimax-cn',
    type: 'llm',
    category: 'api',
    enabled: true,
    models: ['MiniMax-M3.1-Flash', 'MiniMax-M3'],
    defaultModel: 'MiniMax-M3',
    ...overrides,
  } as ModelEntry;
}

function makeModelState(
  entries: ModelEntry[],
  opts: { activeLlm?: string | null; loaded?: boolean } = {},
): ModelState {
  return {
    entries,
    activeModelIds: {
      llm: opts.activeLlm ?? null,
      stt: null,
      tts: null,
      vision: null,
      image: null,
    },
    activeModelByCapability: {},
    validationStatus: {},
    loaded: opts.loaded ?? true,
  } as ModelState;
}

function makeEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'emp-1',
    name: '视频策划',
    role: 'member',
    ...overrides,
  } as unknown as Employee;
}

function makeCeo(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'ceo-1',
    name: 'Alex',
    role: 'director',
    ...overrides,
  } as unknown as Employee;
}

describe('resolveEmployeeLlm — 「跟随」不是「未配置」', () => {
  it('① 员工显式选了引擎 + 模型 ⇒ 钉住这一对（wire id，不是 entry.id）', () => {
    const entry = makeEntry({
      api: 'anthropic-messages',
      baseUrl: 'https://api.minimaxi.com/anthropic',
    });
    const employee = makeEmployee({
      modelProvider: entry.id,
      modelName: 'MiniMax-M3.1-Flash',
    });
    const res = resolveEmployeeLlm({
      employee,
      employees: [employee],
      ceo: makeCeo(),
      modelState: makeModelState([entry]),
    });
    expect(res.ok).toBe(true);
    expect(res.binding?.providerId).toBe('minimax-cn');
    expect(res.binding?.modelName).toBe('MiniMax-M3.1-Flash');
    expect(res.binding?.source).toBe('employee');
    // ⭐ v1.0.36 —— binding 必须带着兜底协议/端点出厂（下游才可透传）。
    expect(res.binding?.api).toBe('anthropic-messages');
    expect(res.binding?.baseUrl).toBe('https://api.minimaxi.com/anthropic');
  });

  it('② 员工选了引擎、模型留空（= UI 的「跟随引擎默认」）⇒ 用该引擎的默认模型', () => {
    // ⭐ 这条在旧闸门下会被判成「未配置 LLM 模型」（两个字段没同时非空）。
    const entry = makeEntry();
    const employee = makeEmployee({ modelProvider: entry.id });
    const res = resolveEmployeeLlm({
      employee,
      employees: [employee],
      ceo: makeCeo(),
      modelState: makeModelState([entry]),
    });
    expect(res.ok).toBe(true);
    expect(res.binding?.providerId).toBe('minimax-cn');
    expect(res.binding?.modelName).toBe('MiniMax-M3');
  });

  it('③ 员工什么都没选（= UI 的「跟随 CEO」）⇒ 可执行，且跟 CEO 同一个模型', () => {
    // ⭐⭐ 这就是本次事故的那一条：落库形态 = 两个字段都空。
    const entry = makeEntry();
    const ceo = makeCeo({ modelProvider: entry.id, modelName: 'MiniMax-M3.1-Flash' });
    const employee = makeEmployee();
    const res = resolveEmployeeLlm({
      employee,
      employees: [ceo, employee],
      ceo,
      modelState: makeModelState([entry]),
    });
    expect(res.ok).toBe(true);
    expect(res.binding?.providerId).toBe('minimax-cn');
    expect(res.binding?.modelName).toBe('MiniMax-M3.1-Flash');
    expect(res.binding?.source).toBe('ceo');
  });

  it('④ 跟随 CEO 而 CEO 没有显式引擎 ⇒ 落到全局 activeModelIds', () => {
    const entry = makeEntry();
    const ceo = makeCeo();
    const employee = makeEmployee();
    const res = resolveEmployeeLlm({
      employee,
      employees: [ceo, employee],
      ceo,
      modelState: makeModelState([entry], { activeLlm: entry.id }),
    });
    expect(res.ok).toBe(true);
    expect(res.binding?.providerId).toBe('minimax-cn');
    expect(res.binding?.source).toBe('global');
  });

  it('⑤ 员工的引擎指向**已删除**的条目 ⇒ 不失败，落到兜底链', () => {
    // 「模型管理里删了一个条目」不该让所有指向它的员工瞬间瘫痪。
    const entry = makeEntry();
    const employee = makeEmployee({ modelProvider: 'api-llm-deleted-9', modelName: 'x' });
    const res = resolveEmployeeLlm({
      employee,
      employees: [employee],
      ceo: makeCeo(),
      modelState: makeModelState([entry], { activeLlm: entry.id }),
    });
    expect(res.ok).toBe(true);
    expect(res.binding?.providerId).toBe('minimax-cn');
  });

  it('⑥ 目录已加载但一个可用 LLM 都没有 ⇒ ok=false + reason=catalog-empty', () => {
    const employee = makeEmployee();
    const res = resolveEmployeeLlm({
      employee,
      employees: [employee],
      ceo: makeCeo(),
      modelState: makeModelState([], { loaded: true }),
    });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe('catalog-empty');
  });

  it('⑦ 目录**还没加载完** ⇒ ok=true 且不钉（冷启动不误杀任务）', () => {
    const employee = makeEmployee();
    const res = resolveEmployeeLlm({
      employee,
      employees: [employee],
      ceo: makeCeo(),
      modelState: makeModelState([], { loaded: false }),
    });
    expect(res.ok).toBe(true);
    expect(res.binding).toBeUndefined();
  });

  it('⑧ modelState 整个缺失（老测试 store / 早期启动）⇒ ok=true 且不崩', () => {
    const employee = makeEmployee();
    const res = resolveEmployeeLlm({
      employee,
      employees: [employee],
      ceo: makeCeo(),
      modelState: undefined,
    });
    expect(res.ok).toBe(true);
    expect(res.binding).toBeUndefined();
  });

  it('⑨ 官方算力总开关打开 ⇒ 钉网关条目（不跟 CEO 的旧绑定）', () => {
    const gateway = makeEntry({
      id: 'api-llm-ddn-official',
      name: 'DDN 官方算力',
      providerId: 'ddn-official',
      models: ['ddn-gpt-4o'],
      defaultModel: 'ddn-gpt-4o',
    });
    const other = makeEntry();
    const ceo = makeCeo({ modelProvider: other.id, modelName: 'MiniMax-M3' });
    const employee = makeEmployee();
    const res = resolveEmployeeLlm({
      employee,
      employees: [ceo, employee],
      ceo,
      modelState: makeModelState([other, gateway], { activeLlm: gateway.id }),
    });
    expect(res.ok).toBe(true);
    expect(res.binding?.providerId).toBe('ddn-official');
  });

  it('⑩ 员工记录的 provider 是**显示名**（不是 entry.id）也能命中', () => {
    const entry = makeEntry();
    const employee = makeEmployee({ modelProvider: 'MiniMax (CN)' });
    const res = resolveEmployeeLlm({
      employee,
      employees: [employee],
      ceo: makeCeo(),
      modelState: makeModelState([entry]),
    });
    expect(res.ok).toBe(true);
    expect(res.binding?.providerId).toBe('minimax-cn');
  });

  it('⑪ 员工显式模型已不在条目的 models 中（陈旧/下线模型名）⇒ 回落默认模型', () => {
    const entry = makeEntry();
    const employee = makeEmployee({
      modelProvider: entry.id,
      modelName: 'MiniMax-M1-retired',
    });
    const res = resolveEmployeeLlm({
      employee,
      employees: [employee],
      ceo: makeCeo(),
      modelState: makeModelState([entry]),
    });
    expect(res.ok).toBe(true);
    expect(res.binding?.providerId).toBe('minimax-cn');
    expect(res.binding?.modelName).toBe('MiniMax-M3');
  });

  it('⑫ 真机回归：CEO 残留 deepseek-chat 而条目只有 deepseek-flash ⇒ 不把陈旧名钉给 sidecar', () => {
    // 定时任务无 assignee ⇒ 由 CEO 代跑 ⇒ 命中①员工显式绑定分支。
    // sidecar models.json 里 deepseek 条目只有 deepseek-flash；
    // 旧值 deepseek-chat 透传会触发 resolvePinnedModel 的 Path 3 硬错误。
    const entry = makeEntry({
      id: 'api-llm-deepseek-1792288322775',
      name: 'deepseek',
      providerId: 'deepseek',
      models: ['deepseek-flash'],
      defaultModel: 'deepseek-flash',
    });
    const ceo = makeCeo({ modelProvider: entry.id, modelName: 'deepseek-chat' });
    const res = resolveEmployeeLlm({
      employee: ceo,
      employees: [ceo],
      ceo,
      modelState: makeModelState([entry]),
    });
    expect(res.ok).toBe(true);
    expect(res.binding?.providerId).toBe('deepseek');
    expect(res.binding?.modelName).toBe('deepseek-flash');
  });
});

describe('resolveEmployeeLlm — 口径细节', () => {
  it('wireProviderIdOf：显式 providerId 优先于显示名推导', () => {
    expect(wireProviderIdOf(makeEntry())).toBe('minimax-cn');
    expect(wireProviderIdOf(makeEntry({ providerId: '', name: 'DeepSeek' }))).toBe('deepseek');
  });

  it('pickModelForEntry：显式模型优先，其次默认模型，最后第一个模型', () => {
    const entry = makeEntry();
    expect(pickModelForEntry(entry, 'MiniMax-M3.1-Flash')).toBe('MiniMax-M3.1-Flash');
    // ⭐ 显式模型必须属于该条目：陈旧的/已下线的模型名不能透传给 sidecar。
    expect(pickModelForEntry(entry, 'MiniMax-M1-retired')).toBe('MiniMax-M3');
    expect(pickModelForEntry(entry)).toBe('MiniMax-M3');
    expect(pickModelForEntry({ ...entry, defaultModel: undefined })).toBe('MiniMax-M3.1-Flash');
    expect(pickModelForEntry({ ...entry, defaultModel: undefined, models: [] })).toBe('');
  });
});
