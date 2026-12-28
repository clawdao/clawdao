/**
 * `unattended-model-pin` —— **无人值守回合**的模型钉选守卫（v1.0.39 / plan 181）。
 *
 * ## 为什么要这个守卫
 *
 * 2026-12-11 用户实测（任务中心 → 托管任务）：
 *
 * ```
 * LLM 请求失败: 404: {"message":"Not Found (request_id: be0a1b63-…)",
 *                    "type":"not_found_error","param":null,"code":"not_found_error"}
 * ```
 *
 * 真机取证链见 `docs/plans/v1/v1.0.39/181-hosted-task-llm-404-model-pin.md`。
 * 一句话根因：**托管 / 抢单两条链路调 `promptEmployee` 时不钉模型**
 * ⇒ SDK 走 `findInitialModel()` 兜底，从**内置目录**挑 `deepseek/deepseek-v4-pro`
 * ⇒ provider composer 把用户自配的 provider 级 baseUrl（`…/anthropic`）盖到它身上、
 *   **保留内置 api**（`openai-completions`）⇒ 端点 / 协议混搭 ⇒ 上游 404。
 *
 * ⇒ 本守卫钉死两件事：
 *   ① 钉选走**既有唯一机制**（fix-52 的 `resolveDispatchModelPin`），三级顺序不变；
 *   ② 钉上以后**摊平成 prompt 参数**的那一步只有一份实现（§10 单一机制）。
 *
 * Run with: bun test src/__tests__/unattended-model-pin.test.ts
 */
import { describe, expect, test } from 'bun:test';

import {
  resolveUnattendedModelPin,
  unattendedModelPinFields,
} from '../extensions/unattended-model-pin';
import type { RosterEmployee } from '../extensions/employee-roster';

function employee(over: Partial<RosterEmployee> & { id: string }): RosterEmployee {
  return {
    name: over.id,
    title: null,
    role: 'member',
    status: 'created',
    orgId: 'org-1',
    roleTitle: null,
    roleGoal: null,
    roleBackstory: null,
    systemPrompt: null,
    personality: null,
    capabilities: [],
    skills: [],
    tools: [],
    modelProvider: null,
    modelName: null,
    canDelegate: false,
    canEscalate: true,
    isFallback: false,
    toolAccess: 'readwrite',
    maxConcurrentTasks: null,
    canRequestScaling: null,
    appLinks: [],
    ...over,
  };
}

const DIRECTOR = employee({
  id: 'ceo-1',
  name: 'Alex',
  role: 'director',
  modelProvider: 'minimax-cn',
  modelName: 'MiniMax-M3.1-Flash',
});

describe('plan 181 ① — 钉选的三级顺序（与派工完全一致）', () => {
  test('目标员工自己配了模型 ⇒ 用它的（source=employee）', () => {
    const pin = resolveUnattendedModelPin({
      employeeId: 'fixer-1',
      roster: [
        employee({ id: 'fixer-1', modelProvider: 'deepseek', modelName: 'deepseek-flash' }),
        DIRECTOR,
      ],
    });
    expect(pin).toEqual({
      provider: 'deepseek',
      model: 'deepseek-flash',
      source: 'employee',
    });
  });

  test('执行员工不在花名册里（托管单的常态）⇒ 落到 CEO（source=ceo）', () => {
    const pin = resolveUnattendedModelPin({ employeeId: 'issue-fixer', roster: [DIRECTOR] });
    expect(pin).toEqual({
      provider: 'minimax-cn',
      model: 'MiniMax-M3.1-Flash',
      source: 'ceo',
    });
  });

  test('员工在花名册里但**没配**模型 ⇒ 落到 CEO（= UI 的「跟随 CEO」）', () => {
    const pin = resolveUnattendedModelPin({
      employeeId: 'fixer-1',
      roster: [employee({ id: 'fixer-1' }), DIRECTOR],
    });
    expect(pin?.source).toBe('ceo');
    expect(pin?.provider).toBe('minimax-cn');
  });

  test('员工与 CEO 都没配模型 ⇒ null（**不钉**，由调用方告警）', () => {
    const pin = resolveUnattendedModelPin({
      employeeId: 'issue-fixer',
      roster: [employee({ id: 'other' })],
    });
    expect(pin).toBeNull();
  });

  test('花名册里有多条 director ⇒ 取第一条（与派工链路一致）', () => {
    const pin = resolveUnattendedModelPin({
      employeeId: 'issue-fixer',
      roster: [
        employee({ id: 'ceo-2', role: 'director', modelProvider: 'p2', modelName: 'm2' }),
        DIRECTOR,
      ],
    });
    expect(pin?.provider).toBe('p2');
  });
});

describe('plan 181 ② — 摊平成 prompt 参数（唯一实现）', () => {
  test('有钉选 ⇒ modelProvider + modelName + strictModelPin', () => {
    expect(
      unattendedModelPinFields({
        provider: 'minimax-cn',
        model: 'MiniMax-M3.1-Flash',
        source: 'ceo',
      }),
    ).toEqual({
      modelProvider: 'minimax-cn',
      modelName: 'MiniMax-M3.1-Flash',
      strictModelPin: true,
    });
  });

  test('没钉选 ⇒ 空对象（**不传** modelProvider ⇒ 语义与今天一致）', () => {
    expect(unattendedModelPinFields(null)).toEqual({});
  });

  test('strictModelPin 必须为 true —— 钉不上就失败，绝不静默换模型', () => {
    const fields = unattendedModelPinFields({
      provider: 'p',
      model: 'm',
      source: 'employee',
    });
    expect(fields.strictModelPin).toBe(true);
  });
});
