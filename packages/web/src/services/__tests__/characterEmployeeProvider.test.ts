/**
 * `employeeToCharacterCard` 的 provider 投影 —— **Q-14「一次设置全部切换」靠的就是它**。
 *
 * ── 为什么这条链必须被钉住 ───────────────────────────────────────────────
 * 官方算力总开关（`setOfficialGatewayEnabled`）写的是 **一个**字段：
 * `employee.items[].modelProvider`。
 * 而 `SessionPanel` 里真正决定「一个会话用哪个模型」的是 `resolveCharacterLLM`，
 * 它的**第一优先级**是**角色卡上的显式绑定** `character.provider.engineId`
 * —— 也就是说，角色卡那一层若与 `emp.modelProvider` 脱钩，
 * 总开关就**只对一半会话生效**。
 *
 * 让两层不脱钩的，是 `characterEmployee.ts:46` 这一行派生：
 *     engineId: emp.modelProvider || undefined
 * ⇒ **单一机制**：角色卡是员工字段的投影，不存在第二套实现。
 *
 * ⚠️ 本文件的存在理由是 plan 065 **Δ209 的登记缺口**：
 *   `resolveCharacterLLM` 本身零测试且**未导出**（要测得先做提取重构），
 *   而当时「角色卡从 `emp.modelProvider` 派生」这条**没有任何断言保护** ——
 *   有人把那一行改成读别的字段，**所有测试照样全绿**，而 Q-14 的承诺静默失效。
 *   本文件补的正是这一环，**且不需要任何重构**（这个函数是导出的）。
 *
 * 判据：**投影必须与源字段一致**（不是「有值就行」）——
 * 所以正例用真实的 `OFFICIAL_GATEWAY_ENTRY_ID`，而不是随便一个字符串。
 */
import { describe, expect, it } from 'vitest';
import type { Employee } from '@clawdao/shared-types';
import { employeeToCharacterCard } from '../characterEmployee';
import { OFFICIAL_GATEWAY_ENTRY_ID } from '../llm/officialGateway';

function makeEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'emp-1',
    name: '小爪',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Employee;
}

describe('employeeToCharacterCard：provider 必须由 employee 字段派生', () => {
  it('modelProvider 就是 engineId —— 官方算力开关正是靠这一行生效', () => {
    // 场景：用户打开「全部使用官方算力」后，thunk 把每个员工的
    // modelProvider 置成网关条目 id。角色卡必须原样带过去，
    // 否则 resolveCharacterLLM 的第一优先级仍指向旧引擎。
    const card = employeeToCharacterCard(
      makeEmployee({ modelProvider: OFFICIAL_GATEWAY_ENTRY_ID }),
    );

    expect(card.provider?.engineId).toBe(OFFICIAL_GATEWAY_ENTRY_ID);
  });

  it('任意 provider id 都原样投影（这条性质与「是不是网关」无关）', () => {
    const card = employeeToCharacterCard(makeEmployee({ modelProvider: 'api-llm-deepseek-1' }));
    expect(card.provider?.engineId).toBe('api-llm-deepseek-1');
  });

  it('modelName / temperature / maxTokens 一并投影，engineId 缺省为 undefined', () => {
    // 部分配置：只有模型名没有 provider ⇒ 不能凭空造一个 engineId，
    // 否则会挡住 resolveCharacterLLM 回落全局默认那条路。
    const card = employeeToCharacterCard(
      makeEmployee({ modelName: 'deepseek-chat', temperature: 0.3, maxTokens: 2048 }),
    );

    expect(card.provider).toBeDefined();
    expect(card.provider?.engineId).toBeUndefined();
    expect(card.provider?.model).toBe('deepseek-chat');
    expect(card.provider?.temperature).toBe(0.3);
    expect(card.provider?.maxTokens).toBe(2048);
  });

  it('四个字段全空时**不产生** provider 对象（反向对照：别造空壳）', () => {
    const card = employeeToCharacterCard(makeEmployee());
    expect(card.provider).toBeUndefined();
  });

  it('切换开关会改变投影结果 —— 同一份员工数据，开/关两种模型都要能投影出来', () => {
    const before = employeeToCharacterCard(makeEmployee({ modelProvider: 'api-llm-deepseek-1' }));
    const after = employeeToCharacterCard(makeEmployee({ modelProvider: OFFICIAL_GATEWAY_ENTRY_ID }));

    expect(before.provider?.engineId).toBe('api-llm-deepseek-1');
    expect(after.provider?.engineId).toBe(OFFICIAL_GATEWAY_ENTRY_ID);
    // 关闭时要能还原回原模型（thunk 读快照还原 employee's modelProvider）
    expect(before.provider?.engineId).not.toBe(after.provider?.engineId);
  });
});
